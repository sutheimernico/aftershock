"""Monthly archive files -> one compact table per operating day.

An operating day holds every run that *started* on that date, so a night train stays in one piece. Times are minutes
since midnight of the operating day and may exceed 1440.
"""

import datetime as dt
from pathlib import Path

import polars as pl

BUS_TYPES = ["Bus", "bus", "SWEBu", "Bsv", "BuSWE", "BusN", "BUS"]
LONG_DISTANCE = [
    "ICE", "IC", "EC", "ECE", "TGV", "RJ", "RJX", "NJ", "EN", "FLX", "EUR", "WB", "IR", "D", "ES", "NZ",
]  # fmt: skip
METRO = ["S", "SBH"]

COLUMNS = [
    "id", "eva", "xml_station_name", "train_type", "train_number", "line_number", "train_line_station_num",
    "arrival_planned_time", "arrival_change_time", "departure_planned_time", "departure_change_time",
    "arrival_is_canceled", "departure_is_canceled", "is_additional_stop",
]  # fmt: skip


def category() -> pl.Expr:
    """0 long distance, 1 regional, 2 S-Bahn."""
    return (
        pl.when(pl.col("train_type").is_in(LONG_DISTANCE))
        .then(0)
        .when(pl.col("train_type").is_in(METRO))
        .then(2)
        .otherwise(1)
        .cast(pl.Int8)
    )


def parse_ids(frame: pl.LazyFrame) -> pl.LazyFrame:
    """`<trip hash>-<yymmddHHMM of the run start>-<stop number>`; the hash is stable across days."""
    parts = pl.col("id").str.extract_groups(r"^(-?\d+)-(\d{10})-(\d+)$")
    return frame.with_columns(
        trip=parts.struct[0].cast(pl.Int64, strict=False),
        start=parts.struct[1].str.to_datetime("%y%m%d%H%M", strict=False),
    ).filter(pl.col("trip").is_not_null() & pl.col("start").is_not_null())


def minutes(column: str) -> pl.Expr:
    midnight = pl.col("start").dt.truncate("1d")
    return (pl.col(column) - midnight).dt.total_minutes().cast(pl.Int32)


def day_table(frame: pl.LazyFrame) -> pl.LazyFrame:
    return (
        parse_ids(frame.filter(~pl.col("train_type").is_in(BUS_TYPES)))
        .select(
            day=pl.col("start").dt.date(),
            trip="trip",
            start=pl.col("start").dt.hour().cast(pl.Int32) * 60 + pl.col("start").dt.minute(),
            seq=pl.col("train_line_station_num").cast(pl.Int16),
            eva=pl.col("eva").cast(pl.Int32, strict=False),
            name=pl.col("xml_station_name").cast(pl.Categorical),
            type=pl.col("train_type").cast(pl.Categorical),
            number=pl.col("train_number").cast(pl.Int32, strict=False),
            line=pl.col("line_number").cast(pl.Categorical),
            cat=category(),
            pa=minutes("arrival_planned_time"),
            pd=minutes("departure_planned_time"),
            aa=minutes("arrival_change_time"),
            ad=minutes("departure_change_time"),
            ca=pl.col("arrival_is_canceled"),
            cd=pl.col("departure_is_canceled"),
            extra=pl.col("is_additional_stop"),
        )
        .unique(["day", "trip", "start", "seq"], keep="first")
    )


def ingest_month(path: Path, out: Path) -> list[dt.date]:
    """Write one parquet per operating day. Runs crossing the month boundary are merged on the second pass."""
    out.mkdir(parents=True, exist_ok=True)
    lazy = pl.scan_parquet(path).select(COLUMNS)
    year, month = int(path.stem[-7:-3]), int(path.stem[-2:])
    first = dt.datetime(year, month, 1)
    written: list[dt.date] = []
    planned = pl.coalesce("departure_planned_time", "arrival_planned_time")
    for lo, hi in ((-2, 10), (10, 20), (20, 33)):
        window = (first + dt.timedelta(days=lo), first + dt.timedelta(days=hi))
        chunk = day_table(
            lazy.filter(planned.is_between(window[0], window[1] + dt.timedelta(days=1)))
        ).collect()
        for (day,), table in chunk.partition_by("day", as_dict=True).items():
            if not (window[0].date() <= day < window[1].date()):
                continue
            target = out / f"{day}.parquet"
            if target.exists():
                table = pl.concat(
                    [pl.read_parquet(target), table], how="vertical_relaxed"
                ).unique(["day", "trip", "start", "seq"], keep="first")
            table.sort("trip", "start", "seq").write_parquet(target)
            written.append(day)
    return sorted(set(written))
