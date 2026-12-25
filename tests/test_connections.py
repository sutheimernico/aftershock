import polars as pl

from domino import connections


def day(feeder_late: int, connector_late: int, run_id: int = 0):
    """Feeder a arrives 10:00 at place 7; connector b starts there at 10:05."""
    base = {"trip": 1, "run": 0, "cat": 1, "ca": False, "cd": False}
    return pl.DataFrame(
        [
            base | {"place": 3, "first": True, "last": False, "pa": None, "pd": 540, "da": None, "dd": 0},
            base | {"place": 7, "first": False, "last": True, "pa": 600, "pd": None, "da": feeder_late, "dd": None},
            base
            | {"trip": 2, "run": 1, "place": 7, "first": True, "last": False}
            | {"pa": None, "pd": 605, "da": None, "dd": connector_late},
        ],
        schema_overrides={"da": pl.Int32, "dd": pl.Int32, "pa": pl.Int32, "pd": pl.Int32},
    )


NONE = pl.DataFrame(schema={"trip": pl.Int64, "trip_b": pl.Int64})


def test_only_days_on_which_the_feeder_came_too_late_count():
    assert connections.informative(day(0, 0), NONE).height == 0
    assert connections.informative(day(3, 0), NONE).height == 0
    rows = connections.informative(day(8, 5), NONE)
    assert rows.select("need", "waited").rows() == [(4, True)]
    assert connections.informative(day(8, 0), NONE)["waited"].to_list() == [False]
    assert connections.informative(day(8, 30), NONE)["waited"].to_list() == [False]


def test_known_vehicle_links_are_left_out():
    linked = pl.DataFrame({"trip": [1], "trip_b": [2]})
    assert connections.informative(day(8, 5), linked).height == 0


def test_a_train_that_is_always_late_is_no_evidence_for_waiting():
    waits = [day(8, 5)] * 6 + [day(0, 0)] * 60
    always = [day(8, 5)] * 6 + [day(0, 5)] * 60

    def belief(days):
        rows = connections.chance(
            pl.concat(connections.informative(d, NONE) for d in days),
            pl.concat(connections.departures(d) for d in days),
        )
        return connections.posterior(rows)[0]["belief"][0]

    assert belief(waits) > 0.9
    assert belief(always) < 0.5
