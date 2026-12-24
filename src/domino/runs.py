"""Clean one operating day into the stop and run tables the engine reads."""

import datetime as dt

import polars as pl

from domino import paths

REAL_TIME_MIN = 0.03  # runs of lines that never deviate by a minute have no live data


def load(day: dt.date | str) -> pl.DataFrame:
    return pl.read_parquet(paths.DAYS / f"{day}.parquet").with_columns(pl.col("type", "line", "name").cast(pl.String))


def clean(raw: pl.DataFrame, place_of: pl.DataFrame) -> pl.DataFrame:
    """One row per stop with gaps filled, ordered by run. Adds `run` (0..n), `i`, `last`, `place`, `da`, `dd`.

    Dropped: stops without a known place, runs with fewer than two stops, runs whose timetable runs backwards.
    """
    run = ["trip", "start"]
    stops = (
        raw.join(place_of.select("eva", "place"), on="eva", how="inner")
        .sort(*run, "seq")
        .with_columns(i=pl.int_range(pl.len()).over(run), n=pl.len().over(run))
        .filter(pl.col("n") >= 2)
        .with_columns(last=pl.col("i") == pl.col("n") - 1, first=pl.col("i") == 0)
        .with_columns(da=pl.col("aa") - pl.col("pa"), dd=pl.col("ad") - pl.col("pd"))
        .with_columns(
            pa=pl.when("first").then(None).otherwise(pl.coalesce("pa", "pd")),
            pd=pl.when("last").then(None).otherwise(pl.coalesce("pd", "pa")),
            da=pl.when("first").then(None).otherwise(pl.coalesce("da", "dd")),
            dd=pl.when("last").then(None).otherwise(pl.coalesce("dd", "da")),
            ca=pl.when(pl.col("pa").is_null()).then("cd").otherwise("ca"),
            cd=pl.when(pl.col("pd").is_null()).then("ca").otherwise("cd"),
        )
    )
    before = pl.col("pd").shift(1).over(run)
    ok = (
        (pl.col("first") | (pl.col("pa").is_not_null() & (pl.col("pa") >= before)))
        & (pl.col("last") | (pl.col("pd").is_not_null() & (pl.col("first") | (pl.col("pd") >= pl.col("pa")))))
        & pl.coalesce("pd", "pa").is_between(0, 3200)
        & pl.coalesce("dd", "da").is_between(-60, 1200)
    )
    return (
        stops.with_columns(ok=ok.fill_null(False).all().over(run))
        .filter("ok")
        .sort(*run, "i")
        .with_columns(run=(pl.col("first").cast(pl.Int32).cum_sum() - 1))
        .drop("ok", "aa", "ad", "name")
    )


def legs_of(stops: pl.DataFrame) -> pl.DataFrame:
    """Adds the next stop's columns to each departure: `to`, `pa2`, `da2`, `ca2`."""
    ahead = pl.col("place", "pa", "da", "ca").shift(-1).over("run")
    return stops.with_columns(ahead.name.suffix("_next")).rename(
        {"place_next": "to", "pa_next": "pa2", "da_next": "da2", "ca_next": "ca2"}
    )
