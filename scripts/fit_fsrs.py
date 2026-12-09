#!/usr/bin/env python3
"""Fit personal FSRS-6 parameters with the official optimizer (fsrs-rs, via fsrs-rs-python) (R36).

Input (stdin): the JSON returned by `select private.fsrs_training_data();`.
Output (stdout): one result per eligible member, each with the SQL to store the parameters when they predict
better than the ones in use:

  [{"user_id", "owner", "reviews", "accept", "log_loss", "log_loss_baseline", "rmse_bins", "rmse_bins_baseline",
    "weights", "sql"}]

How "better" is decided: 5-fold cross-validation over cards. In each fold the optimizer is fitted on the other
cards, and both the fitted and the current parameters are scored on the held-out cards' reviews, so the two
log losses are measured on exactly the same reviews and neither has seen them. The parameters that are stored
are then fitted on all reviews. Splitting by card keeps one card's later reviews out of its own training data.
"""
import json
import random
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


def fit(items):
    return list(F.FSRS(list(F.DEFAULT_PARAMETERS)).compute_parameters(items))


def weighted(evals):
    n = sum(k for k, _ in evals)
    return {
        "log_loss": sum(k * e.log_loss for k, e in evals) / n,
        "rmse_bins": sum(k * e.rmse_bins for k, e in evals) / n,
    }


def cross_validate(cards, current):
    order = list(range(len(cards)))
    random.Random(SEED).shuffle(order)
    fitted, baseline = [], []
    for f in range(FOLDS):
        test_idx = set(order[f::FOLDS])
        train = items_of([c for i, c in enumerate(cards) if i not in test_idx])
        test = items_of([c for i, c in enumerate(cards) if i in test_idx])
        if not train or not test:
            continue
        fitted.append((len(test), F.FSRS(fit(train)).evaluate(test)))
        baseline.append((len(test), F.FSRS(current).evaluate(test)))
    return weighted(fitted), weighted(baseline)


def sql_literal(text):
    return "'" + text.replace("'", "''") + "'"


def run(data):
    results = []
    optimizer = f"fsrs-rs-python {version('fsrs-rs-python')}"
    for m in data.get("eligible", []):
        cards = [c for c in m["cards"] if len(c) >= 1]
        current = [float(x) for x in m["current_weights"]]
        cv, base = cross_validate(cards, current)
        weights = [round(float(x), 6) for x in fit(items_of(cards))]
        accept = cv["log_loss"] < base["log_loss"]
        meta = {
            "reviews": m["reviews"],
            "log_loss": round(cv["log_loss"], 6),
            "log_loss_baseline": round(base["log_loss"], 6),
            "rmse_bins": round(cv["rmse_bins"], 6),
            "rmse_bins_baseline": round(base["rmse_bins"], 6),
            "optimizer": optimizer,
            "validation": f"{FOLDS}-fold cross-validation over cards",
        }
        sql = ("select private.set_user_weights(" + sql_literal(m["user_id"]) + "::uuid, array["
               + ", ".join(repr(w) for w in weights) + "]::float8[], " + sql_literal(json.dumps(meta)) + "::jsonb);")
        results.append({"user_id": m["user_id"], "owner": bool(m.get("owner")), "reviews": m["reviews"], "accept": accept, **meta,
                        "weights": weights, "sql": sql if accept else None})
    return results


if __name__ == "__main__":
    json.dump(run(json.load(sys.stdin)), sys.stdout, ensure_ascii=False, indent=2)
    print()
