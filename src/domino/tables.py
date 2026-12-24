"""Learned constants of the network: minimum run and dwell times, headways, unused slack.

Everything here is estimated from training days only.
"""

import numpy as np
import polars as pl

SHRINK = 20.0  # pseudo-observations of the pooled estimate
LATE = 3  # minutes; only late trains show what the technical minimum is
HEADWAY_WINDOW = 15
MIN_PAIRS = 150


def middle_mean(column: str) -> pl.Expr:
    """Mean of the middle half: minutes are whole numbers, a plain median would throw the fraction away."""
    c = pl.col(column)
    inside = c.is_between(c.quantile(0.25), c.quantile(0.75))
    return c.filter(inside).mean()


def run_samples(legs: pl.DataFrame) -> pl.DataFrame:
    valid = ~pl.col("last") & ~pl.col("cd") & ~pl.col("ca2") & pl.col("to").is_not_null()
    return legs.filter(valid).select(
        "place",
        "to",
        "cat",
        "run",
        planned=pl.col("pa2") - pl.col("pd"),
        before="dd",
        took=pl.col("pa2") + pl.col("da2") - pl.col("pd") - pl.col("dd"),
    )


def dwell_samples(stops: pl.DataFrame) -> pl.DataFrame:
    valid = ~pl.col("first") & ~pl.col("last") & ~pl.col("ca") & ~pl.col("cd")
    return stops.filter(valid).select(
        "place",
        "cat",
        planned=pl.col("pd") - pl.col("pa"),
        before="da",
        took=pl.col("pd") + pl.col("dd") - pl.col("pa") - pl.col("da"),
    )


def is_late() -> pl.Expr:
    """Late enough that waiting for the timetable no longer plays a role."""
    return (pl.col("before") >= LATE) & (pl.col("before") >= pl.col("planned").clip(0, 10))


def shrunk_minimum(late: pl.DataFrame, planned: pl.DataFrame, keys: list[str]) -> pl.DataFrame:
    """Typical duration of late trains, pulled towards the category's usual ratio where there is little evidence.

    late: samples that pass `is_late`. planned: keys plus the usual scheduled duration of every activity.
    """
    pooled = late.group_by("cat").agg(ratio=pl.col("took").sum() / pl.col("planned").sum().clip(1))
    seen = late.group_by(keys).agg(seen=middle_mean("took"), n=pl.len())
    return (
        planned.join(pooled, on="cat", how="left")
        .join(seen, on=keys, how="left")
        .with_columns(
            guess=pl.col("planned") * pl.col("ratio").fill_null(1.0).clip(0.3, 1.0), n=pl.col("n").fill_null(0)
        )
        .with_columns(
            minimum=(pl.col("seen").fill_null(0) * pl.col("n") + pl.col("guess") * SHRINK) / (pl.col("n") + SHRINK)
        )
        .sort(keys)
    )


def unused_slack(samples: pl.DataFrame, minimum: pl.DataFrame, levels: int = 16) -> np.ndarray:
    """How much of the available slack late runs leave unused, per run, as quantiles in 1/256."""
    used = (
        samples.join(minimum.select("place", "to", "cat", "minimum"), on=["place", "to", "cat"])
        .filter(pl.col("before") >= 5)
        .with_columns(slack=(pl.col("planned") - pl.col("minimum")).clip(0))
        .group_by("day", "run")
        .agg(slack=pl.col("slack").sum(), won=(pl.col("planned") - pl.col("took")).clip(-3, None).sum())
        .filter(pl.col("slack") >= 4)
        .select(unused=(1 - pl.col("won") / pl.col("slack")).clip(0, 1))["unused"]
        .to_numpy()
    )
    if len(used) < 100:
        return np.zeros(1, np.uint16)
    return np.round(np.quantile(used, (np.arange(levels) + 0.5) / levels) * 256).astype(np.uint16)


def departure_gaps(legs: pl.DataFrame, section_of_leg: pl.DataFrame) -> pl.DataFrame:
    """Histogram of the real minutes between consecutive departures into the same directed section."""
    return (
        legs.filter(~pl.col("last") & ~pl.col("cd"))
        .join(section_of_leg, on=["place", "to"], how="inner")
        .with_columns(at=pl.col("pd") + pl.col("dd"))
        .sort("section", "at", "pd")
        .with_columns(
            gap=pl.col("at").diff().over("section"),
            coupled=(pl.col("pd").diff().over("section") == 0),
        )
        .filter(pl.col("gap").is_between(0, HEADWAY_WINDOW) & ~(pl.col("coupled") & (pl.col("gap") == 0)))
        .group_by("section", "gap")
        .agg(n=pl.len())
    )


def headways(gaps: pl.DataFrame, sections: int) -> np.ndarray:
    """Tenths of a minute per directed section; 0 where the data show trains leaving side by side, or too little."""
    table = np.zeros((sections, HEADWAY_WINDOW + 1))
    table[gaps["section"].to_numpy(), gaps["gap"].to_numpy()] = gaps["n"].to_numpy()
    pairs = table.sum(1)
    share = np.cumsum(table, 1) / np.maximum(pairs, 1)[:, None]
    first = (share >= 0.05).argmax(1)
    single_track = (pairs >= MIN_PAIRS) & (share[:, 1] < 0.03)
    return np.where(single_track, np.clip(first * 10 - 5, 0, 60), 0).astype(np.uint8)
