"""Which days can be trusted, and which period each day belongs to.

The upstream archive polls an API every few hours. When it misses a window, the monthly files report a delay of
exactly 0 instead of "unknown". Used naively, those hours look perfectly punctual. The tell is the share of exact
zeros per hour: it jumps from about 0.3 to 0.9.
"""

import datetime as dt

import polars as pl

DAY_HOURS = range(5, 23)
MAX_EXCESS = 0.12
MIN_STOPS = 300_000

SPLIT = {
    "train": (dt.date(2025, 12, 1), dt.date(2026, 7, 31)),
    "val": (dt.date(2026, 8, 1), dt.date(2026, 8, 31)),
    "test": (dt.date(2026, 9, 1), dt.date(2026, 10, 31)),
}


def split_of(day: dt.date) -> str | None:
    for name, (first, last) in SPLIT.items():
        if first <= day <= last:
            return name
    return None


def zero_shares(stops: pl.DataFrame) -> pl.DataFrame:
    """Share of exactly-zero delays per operating day and planned hour."""
    minute = pl.coalesce("pd", "pa")
    delay = pl.coalesce(pl.col("ad") - pl.col("pd"), pl.col("aa") - pl.col("pa"))
    return (
        stops.with_columns(hour=minute // 60, zero=(delay == 0))
        .filter(pl.col("hour").is_in(list(DAY_HOURS)))
        .group_by("day", "hour")
        .agg(zero=pl.col("zero").mean(), stops=pl.len())
        .sort("day", "hour")
    )


def judge_days(shares: pl.DataFrame) -> pl.DataFrame:
    """One row per day: usable or not, and the worst excess of zeros over the usual share for that hour."""
    typed = shares.with_columns(weekend=pl.col("day").dt.weekday() >= 6)
    usual = typed.group_by("weekend", "hour").agg(usual=pl.col("zero").median())
    return (
        typed.join(usual, on=["weekend", "hour"])
        .with_columns(excess=pl.col("zero") - pl.col("usual"))
        .group_by("day")
        .agg(
            worst_excess=pl.col("excess").max(),
            stops=pl.col("stops").sum(),
            hours=pl.len(),
            bad_hours=(pl.col("excess") > MAX_EXCESS).sum(),
        )
        .with_columns(
            usable=(pl.col("bad_hours") == 0)
            & (pl.col("stops") >= MIN_STOPS)
            & (pl.col("hours") == len(DAY_HOURS))
        )
        .sort("day")
    )
