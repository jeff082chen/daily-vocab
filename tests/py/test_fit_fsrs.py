"""Checks scripts/fit_fsrs.py on simulated review histories: a learner whose memory differs from the default
parameters should get accepted personal parameters; a learner who matches the defaults mostly should not
gain much. Run: python -m unittest discover tests/py"""
import json
import random
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import fit_fsrs  # noqa: E402
import fsrs_rs_python as F  # noqa: E402


def simulate(true_w, n_cards, n_reviews, seed):
    rng = random.Random(seed)
    model = F.FSRS(true_w)
    decay = true_w[20]
    factor = 0.9 ** (-1 / decay) - 1
    cards = []
    for _ in range(n_cards):
        reviews, state = [], None
        for _ in range(n_reviews):
            if state is None:
                g, t = rng.choice([1, 2, 3, 3, 3]), 0
            else:
                t = max(1, round(state.stability * rng.uniform(0.5, 1.5)))
                r = (1 + factor * t / state.stability) ** (-decay)
                g = 1 if rng.random() > r else rng.choice([2, 3, 3, 3])
            reviews.append([g, t])
            state = model.memory_state(F.FSRSItem([F.FSRSReview(a, b) for a, b in reviews]), None)
        cards.append(reviews)
    return cards


class FitTest(unittest.TestCase):
    def test_learner_unlike_defaults_gets_personal_parameters(self):
        w = list(F.DEFAULT_PARAMETERS)
        w[0], w[1], w[2], w[3], w[20] = 1.5, 4.0, 6.0, 20.0, 0.35
        cards = simulate(w, 150, 6, 1)
        data = {"eligible": [{"user_id": "00000000-0000-0000-0000-000000000001",
                              "reviews": sum(len(c) - 1 for c in cards),
                              "current_weights": list(F.DEFAULT_PARAMETERS), "cards": cards}]}
        [r] = fit_fsrs.run(json.loads(json.dumps(data)))
        self.assertTrue(r["accept"], r)
        self.assertLess(r["log_loss"], r["log_loss_baseline"])
        self.assertEqual(len(r["weights"]), 21)
        self.assertIn("private.set_user_weights('00000000-0000-0000-0000-000000000001'::uuid", r["sql"])
        meta = json.loads(r["sql"].split("]::float8[], '")[1].split("'::jsonb")[0])
        self.assertEqual(meta["reviews"], data["eligible"][0]["reviews"])

    def test_items_follow_the_first_rating(self):
        items = fit_fsrs.items_of([[[3, 0], [1, 2], [2, 7]], [[3, 0]]])
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0].long_term_review_cnt(), 1)

    def test_nothing_eligible(self):
        self.assertEqual(fit_fsrs.run({"eligible": [], "below": []}), [])



class GuardTest(unittest.TestCase):
    def setUp(self):
        self.member = {"user_id": "00000000-0000-0000-0000-000000000001", "reviews": 400,
                       "current_weights": list(F.DEFAULT_PARAMETERS), "cards": [[[3, 0], [2, 4]]] * 400}

    def test_partial_or_bad_data_cannot_produce_sql(self):
        for field, value in (("reviews", 401), ("current_weights", [float("nan")] * 21),
                             ("cards", [[[3, 0], [1, -1]]] * 400), ("cards", [[[2, 0]] * 401])):
            with self.subTest(field=field), self.assertRaises(ValueError):
                fit_fsrs.run({"eligible": [{**self.member, field: value}]})

    def test_rounded_tie_skips_final_fit(self):
        from unittest.mock import patch
        scores = [{"log_loss": x, "rmse_bins": 0.1} for x in (0.19999999, 0.2)]
        with patch.object(fit_fsrs, "cross_validate", return_value=scores), patch.object(fit_fsrs, "fit") as fit:
            result, = fit_fsrs.run({"eligible": [self.member]})
            fit.assert_not_called()
            self.assertFalse(result["accept"])
            self.assertIsNone(result["sql"])


if __name__ == "__main__":
    unittest.main()
