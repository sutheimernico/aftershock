"""Finds hours in which a normally busy station stood still, from the reported times alone."""

import polars as pl

MIN_GAP, MAX_GAP = 25, 240  # minutes without any movement
MIN_PLANNED = 8  # stop events that should have happened in the gap
MIN_HELD = 0.7  # share of them that happened after it; the rest was cancelled


def standstills(stops: pl.DataFrame, hours: tuple[int, int] = (6 * 60, 21 * 60)) -> pl.DataFrame:
    """Per place: gaps between reported movements that the timetable does not explain.

    stops: cleaned day. Returns place, from, until, planned (events due in the gap), held (of those, later or
    cancelled). Only the longest gap per place is kept.
    """
    events = pl.concat(
        [
            stops.select("place", plan="pa", late="da", off="ca"),
            stops.select("place", plan="pd", late="dd", off="cd"),
        ]
    ).filter(pl.col("plan").is_not_null() & pl.col("late").is_not_null())
    events = events.with_columns(at=pl.col("plan") + pl.col("late"))
    moved = events.filter(~pl.col("off")).sort("place", "at")
    gaps = (
        moved.with_columns(until=pl.col("at").shift(-1).over("place"))
        .select("place", pl.col("at").alias("from"), "until")
        .filter((pl.col("until") - pl.col("from")).is_between(MIN_GAP, MAX_GAP) & pl.col("from").is_between(*hours))
    )
    return (
        gaps.join(events, on="place")
        .filter((pl.col("plan") > pl.col("from")) & (pl.col("plan") < pl.col("until")))
        .group_by("place", "from", "until")
        .agg(
            planned=pl.len(),
            held=(~pl.col("off")).sum(),
            cancelled=pl.col("off").sum(),
        )
        .filter((pl.col("planned") >= MIN_PLANNED) & (pl.col("held") >= MIN_HELD * pl.col("planned")))
        .sort("held", descending=True)
        .unique("place", keep="first", maintain_order=True)
    )
