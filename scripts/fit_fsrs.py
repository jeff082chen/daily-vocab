#!/usr/bin/env python3
"""Fit personal FSRS-6 parameters with the official optimizer (fsrs-rs, via fsrs-rs-python) (R36).

Input (stdin): the JSON returned by `select private.fsrs_training_data();`.
Output (stdout): one result per eligible member, each with the SQL to store the parameters when they predict
better than the ones in use:

  [{"user_id", "owner", "reviews", "accept", "log_loss", "log_loss_baseline", "rmse_bins", "rmse_bins_baseline",
    "weights", "sql"}]

How "better" is decided: 5-fold cross-validation over cards. In each fold the optimizer is fitted on the other
cards, and both the fitted and the current parameters are scored on the held-out cards' reviews, so the two
log losses are measured on exactly the same reviews but a previously deployed personal baseline may already have seen some reviews. The parameters that are stored
are then fitted on all reviews. Splitting by card keeps one card's later reviews out of its own training data.
"""
import json
import math
import random
from uuid import UUID
import sys
from importlib.metadata import version

import fsrs_rs_python as F

FOLDS = 5
SEED = 20261213


def items_of(cards):
    """One training item per rating that follows an earlier rating of the same card: the history up to it."""
    out = []
    for reviews in cards:
        for i in range(2, len(reviews) + 1):
            out.append(F.FSRSItem([F.FSRSReview(int(g), int(t)) for g, t in reviews[:i]]))
    return out


def checked_weights(weights):
    if len(weights) != 21 or not all(type(x) in (int, float) and math.isfinite(x) for x in weights):
        raise ValueError("expected 21 finite weights")
    return list(weights)


def fit(items):
    return checked_weights(list(F.FSRS(list(F.DEFAULT_PARAMETERS)).compute_parameters(items)))


def weighted(evals):
    n = sum(k for k, _ in evals)
    return {
        "log_loss": sum(k * e.log_loss for k, e in evals) / n,
        "rmse_bins": sum(k * e.rmse_bins for k, e in evals) / n,
    }


def cross_validate(cards, current):
    cards = [card for card in cards if len(card) > 1]
    if len(cards) < FOLDS:
        raise ValueError("not enough distinct cards for five folds")
    order = list(range(len(cards)))
    random.Random(SEED).shuffle(order)
    fitted, baseline = [], []
    for f in range(FOLDS):
        test_idx = set(order[f::FOLDS])
        train = items_of([c for i, c in enumerate(cards) if i not in test_idx])
        test = items_of([c for i, c in enumerate(cards) if i in test_idx])
        if not train or not test:
            raise ValueError("empty fold")
        fitted.append((len(test), F.FSRS(fit(train)).evaluate(test)))
        baseline.append((len(test), F.FSRS(current).evaluate(test)))
    scores = weighted(fitted), weighted(baseline)
    if not all(math.isfinite(x) and x >= 0 for pair in scores for x in pair.values()):
        raise ValueError("invalid validation score")
    return scores


def sql_literal(text):
    return "'" + text.replace("'", "''") + "'"


def run(data):
    results = []
    optimizer = f"fsrs-rs-python {version('fsrs-rs-python')}"
    for m in data.get("eligible", []):
        uid = str(UUID(m["user_id"]))
        cards = m["cards"]
        if not isinstance(cards, list) or not all(isinstance(c, list) and c for c in cards):
            raise ValueError("incomplete card sequences")
        for c in cards:
            for i, (grade, days) in enumerate(c):
                if (type(grade) is not int or not 1 <= grade <= 3 or type(days) is not int
                        or days < 0 or (i == 0 and days != 0)):
                    raise ValueError("invalid rating or elapsed days")
        if (type(m["reviews"]) is not int or m["reviews"] < 400
                or sum(len(c) - 1 for c in cards) != m["reviews"]):
            raise ValueError("ineligible or truncated review history")
        current = checked_weights(m["current_weights"])
        cv, base = cross_validate(cards, current)
        # Compare the actual values submitted to Postgres: a rounded tie must not deploy.
        accept = round(cv["log_loss"], 6) < round(base["log_loss"], 6)
        weights = [round(x, 6) for x in fit(items_of(cards))] if accept else []
        meta = {
            "reviews": m["reviews"],
            "log_loss": round(cv["log_loss"], 6),
            "log_loss_baseline": round(base["log_loss"], 6),
            "rmse_bins": round(cv["rmse_bins"], 6),
            "rmse_bins_baseline": round(base["rmse_bins"], 6),
            "optimizer": optimizer,
            "validation": f"{FOLDS}-fold cross-validation over cards",
        }
        sql = ("select private.set_user_weights(" + sql_literal(uid) + "::uuid, array["
               + ", ".join(repr(w) for w in weights) + "]::float8[], " + sql_literal(json.dumps(meta)) + "::jsonb)"
               + " where private.user_weights('" + uid + "'::uuid) = array["
               + ", ".join(repr(x) for x in current) + "]::float8[]"
               + " and not exists (select 1 from public.user_settings s where s.user_id = '" + uid
               + "'::uuid and date_trunc('month', (s.weights_meta->>'fitted_at')::timestamptz at time zone 'Asia/Taipei')"
               + " = date_trunc('month', now() at time zone 'Asia/Taipei'));")
        results.append({"user_id": m["user_id"], "owner": bool(m.get("owner")), "reviews": m["reviews"], "accept": accept, **meta,
                        "weights": weights, "sql": sql if accept else None})
    return results


if __name__ == "__main__":
    json.dump(run(json.load(sys.stdin)), sys.stdout, ensure_ascii=False, indent=2, allow_nan=False)
    print()
