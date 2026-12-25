import numpy as np
import polars as pl
import pytest

from domino import links


def history(kind: str, days: int, rng: np.random.Generator, trip: int) -> list[dict]:
    """A pair with 10 minutes layover, seen on many days, really linked or not."""
    rows = []
    for _ in range(days):
        da = int(rng.choice([0, 1, 2, 5, 12, 20], p=[0.3, 0.2, 0.2, 0.1, 0.1, 0.1]))
        own = int(rng.choice([0, 1, 3, 9], p=[0.6, 0.25, 0.1, 0.05]))
        dd = max(own, da + 5 - 10) if kind == "linked" else own
        rows.append(
            {"trip": trip, "trip_b": trip + 1, "cat": 1, "layover": 10, "same_type": True, "place": 0,
             "ca": False, "cd_b": False, "pa": 600, "da": da, "pd": 610, "dd": dd}
        )  # fmt: skip
    return rows


def test_history_separates_real_turnarounds_from_neighbours_on_the_platform():
    rng = np.random.default_rng(1)
    rows = []
    for trip in range(0, 200, 2):
        rows += history("linked" if trip < 120 else "apart", 60, rng, trip)
    pairs = pl.DataFrame(rows)
    chance = links.share_later(pairs.filter(pl.col("trip") >= 120).select("cat", "dd"))
    proof = links.evidence(pairs, chance)
    belief = links.posterior(pairs, proof)
    linked = belief.filter(pl.col("trip") < 120)["belief"]
    apart = belief.filter(pl.col("trip") >= 120)["belief"]
    assert linked.min() > 0.9
    assert apart.max() < 0.1
    assert belief["prior"][0] == pytest.approx(0.6, abs=0.06)


def test_without_late_days_the_belief_stays_at_the_prior():
    row = history("linked", 1, np.random.default_rng(0), 0)[0] | {"da": 0, "dd": 0}
    pairs = pl.DataFrame([row] * 30)
    chance = links.share_later(pairs.select("cat", "dd"))
    out = links.posterior(pairs, links.evidence(pairs, chance))
    assert out["informative"].item() == 0
    assert out["belief"].item() == pytest.approx(0.6)


def test_a_punctual_second_run_is_no_proof_when_the_first_came_just_in_time():
    row = history("apart", 1, np.random.default_rng(0), 0)[0] | {"da": 5, "dd": 0}
    pairs = pl.DataFrame([row] * 30)
    assert links.evidence(pairs, links.share_later(pairs.select("cat", "dd"))).height == 0
    missed = pairs.with_columns(da=pl.lit(11))
    assert (
        links.posterior(missed, links.evidence(missed, links.share_later(pairs.select("cat", "dd"))))["belief"][0]
        < 0.01
    )


def test_share_later_counts_the_tail():
    out = links.share_later(pl.DataFrame({"cat": [1] * 4, "dd": [0, 2, 2, 90]}))
    lookup = dict(out.select("dd", "share_later").iter_rows())
    assert lookup[0] == 1
    assert lookup[1] == lookup[2] == 0.75
    assert lookup[3] == lookup[60] == 0.25


def test_candidate_needs_an_ending_run_directly_followed_by_a_starting_one():
    def stop(trip, seq, first, last, pa, pd):
        return {"trip": trip, "start": 0, "seq": seq, "place": 7, "cat": 1, "type": "RE", "first": first, "last": last,
                "pa": pa, "pd": pd, "da": 0, "dd": 0, "ca": False, "cd": False}  # fmt: skip

    stops = pl.DataFrame(
        [
            stop(1, 9, False, True, 600, None),
            stop(2, 1, True, False, None, 615),  # follows 1: candidate
            stop(3, 9, False, True, 700, None),
            stop(4, 5, False, False, 705, 706),  # a through train in between
            stop(5, 1, True, False, None, 710),
        ],
        schema_overrides={"pa": pl.Int32, "pd": pl.Int32},
    )
    platforms = stops.select("trip", "start", "seq", platform=pl.lit("3 Nord"))
    out = links.candidates(stops, platforms)
    assert out.select("trip", "trip_b", "layover").rows() == [(1, 2, 15)]
