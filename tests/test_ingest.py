import datetime as dt

import polars as pl

from domino import ingest, quality


def raw_row(**changes):
    row = {
        "id": "-123-2609102350-1", "eva": "08000152", "xml_station_name": "Hannover Hbf", "train_type": "ICE",
        "train_number": "77", "line_number": None, "train_line_station_num": 1,
        "arrival_planned_time": None, "arrival_change_time": None,
        "departure_planned_time": dt.datetime(2026, 9, 10, 23, 50),
        "departure_change_time": dt.datetime(2026, 9, 11, 0, 5),
        "arrival_is_canceled": False, "departure_is_canceled": False, "is_additional_stop": False,
    }  # fmt: skip
    return row | changes


def frame(rows):
    times = {c: pl.Datetime for c in ingest.COLUMNS if c.endswith("_time")}
    return pl.DataFrame(rows, schema_overrides=times | {"line_number": pl.String}).lazy()


def test_night_run_stays_on_its_start_day():
    second = raw_row(
        id="-123-2609102350-2", train_line_station_num=2, departure_planned_time=None, departure_change_time=None,
        arrival_planned_time=dt.datetime(2026, 9, 11, 1, 0), arrival_change_time=dt.datetime(2026, 9, 11, 1, 9),
    )  # fmt: skip
    out = ingest.day_table(frame([raw_row(), second])).collect().sort("seq")
    assert out["day"].unique().to_list() == [dt.date(2026, 9, 10)]
    assert out["pd"].to_list() == [1430, None]
    assert out["ad"].to_list() == [1445, None]
    assert out["aa"].to_list() == [None, 1509]


def test_buses_and_malformed_ids_are_dropped():
    out = ingest.day_table(frame([raw_row(train_type="Bus"), raw_row(id="broken")])).collect()
    assert out.height == 0


def shares_for(day, zero_at=None):
    return [
        {"day": day, "hour": h, "zero": 0.9 if h == zero_at else 0.3, "stops": 25_000}
        for h in quality.DAY_HOURS
    ]


def test_day_with_a_reporting_hole_is_rejected():
    days = [dt.date(2026, 9, d) for d in (7, 8, 9)]
    rows = shares_for(days[0]) + shares_for(days[1], zero_at=13) + shares_for(days[2])
    verdict = quality.judge_days(pl.DataFrame(rows))
    assert verdict["usable"].to_list() == [True, False, True]


def test_split_has_no_overlap_and_keeps_test_last():
    assert quality.split_of(dt.date(2026, 7, 31)) == "train"
    assert quality.split_of(dt.date(2026, 8, 1)) == "val"
    assert quality.split_of(dt.date(2026, 9, 1)) == "test"
    assert quality.split_of(dt.date(2026, 11, 5)) is None
