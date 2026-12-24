import numpy as np
import polars as pl
import pytest

from domino import pack, tables


def test_pack_round_trip():
    arrays = {"a": np.array([1, 2, 3], np.uint8), "b": np.array([-5, 7], np.int16), "c": np.array([1.5], np.float32)}
    out = pack.loads(pack.dumps(arrays))
    assert {k: v.tolist() for k, v in out.items()} == {"a": [1, 2, 3], "b": [-5, 7], "c": [1.5]}


def test_minimum_uses_late_trains_and_shrinks_thin_evidence():
    def rows(place, n, took, before):
        return [{"place": place, "to": 9, "cat": 1, "planned": 10, "before": before, "took": took}] * n

    samples = pl.DataFrame(rows(1, 500, 8, 12) + rows(1, 500, 10, 0) + rows(2, 2, 4, 12) + rows(2, 50, 10, 0))
    keys = ["place", "to", "cat"]
    planned = samples.group_by(keys).agg(pl.col("planned").median())
    table = tables.shrunk_minimum(samples.filter(tables.is_late()), planned, keys)
    out = {r["place"]: r["minimum"] for r in table.to_dicts()}
    assert out[1] == pytest.approx(8, abs=0.1)
    assert 7 < out[2] < 8, "two observations of 4 must not win against the pool"


def test_headway_only_where_trains_never_leave_side_by_side():
    gaps = pl.DataFrame(
        [(0, 2, 40), (0, 3, 100), (0, 10, 300), (1, 0, 60), (1, 1, 60), (1, 8, 300), (2, 3, 20)],
        schema=["section", "gap", "n"], orient="row",
    )  # fmt: skip
    assert tables.headways(gaps, 3).tolist() == [15, 0, 0]
