"""Do trains wait for connecting trains? Looks at days on which the feeder came in after the planned departure.

A pair (feeder a, connector b) is informative on a day when a arrived a little too late for b, although b itself was
ready to leave on time. Waiting means b left just after a arrived. Trains also leave late for other reasons, so every
wait is weighed against how often this very train leaves with such a delay anyway.
"""

import polars as pl

from domino.links import STAYS_CONSISTENT

TRANSFER = (2, 12)  # planned minutes between arrival and departure
NEED = (2, 10)  # minutes b would have to wait
AFTER = 3  # b left at most this many minutes after a came in
PSEUDO = 20  # days' worth of category average mixed into the record of a single train
SLOT = 15


def _ready(stops: pl.DataFrame) -> pl.DataFrame:
    """Departures of trains that could have left on time."""
    able = pl.col("first") | (pl.col("pa") + pl.col("da") <= pl.col("pd"))
    return stops.filter(~pl.col("last") & ~pl.col("cd") & (pl.col("cat") < 2) & able)


def informative(stops: pl.DataFrame, linked: pl.DataFrame) -> pl.DataFrame:
    """One row per informative pair of the day. linked: trip, trip_b of known vehicle links, which are left out."""
    arrive = stops.filter(~pl.col("first") & ~pl.col("ca") & (pl.col("cat") < 2) & (pl.col("da") >= NEED[0])).select(
        "place", "trip", "pa", cat_a="cat", at=pl.col("pa") + pl.col("da"), run_a="run",
        slot=pl.int_ranges((pl.col("pa") + TRANSFER[0]) // SLOT, (pl.col("pa") + TRANSFER[1]) // SLOT + 1),
    ).explode("slot")  # fmt: skip
    leave = _ready(stops).select(
        "place", "pd", "dd", trip_b="trip", cat="cat", run_b="run", slot=(pl.col("pd") // SLOT).cast(pl.Int64)
    )
    return (
        arrive.with_columns(pl.col("slot").cast(pl.Int64))
        .join(leave, on=["place", "slot"])
        .filter((pl.col("run_a") != pl.col("run_b")) & (pl.col("pd") - pl.col("pa")).is_between(*TRANSFER))
        .with_columns(need=pl.col("at") + 1 - pl.col("pd"))
        .filter(pl.col("need").is_between(*NEED))
        .join(linked, on=["trip", "trip_b"], how="anti")
        .with_columns(waited=(pl.col("dd") - pl.col("need")).is_between(0, AFTER - 1))
        .select("trip", "trip_b", "place", "cat_a", "cat", "need", "waited")
    )


def departures(stops: pl.DataFrame) -> pl.DataFrame:
    """How often each ready train left with which delay on this day: trip_b, place, cat, dd, n."""
    return (
        _ready(stops)
        .group_by(trip_b="trip", place="place", cat="cat", dd=pl.col("dd").clip(0, 60).cast(pl.Int32))
        .agg(n=pl.len())
    )


def chance(rows: pl.DataFrame, seen: pl.DataFrame) -> pl.DataFrame:
    """Adds `chance`: how often this train leaves `need` to `need` + 2 minutes late anyway. seen: from `departures`."""
    needs = pl.DataFrame({"need": range(NEED[0], NEED[1] + 1)}, schema={"need": pl.Int32})
    window = pl.col("dd") - pl.col("need")

    def share(keys: list[str], name: str) -> pl.DataFrame:
        total = seen.group_by(keys).agg(all=pl.col("n").sum())
        hits = seen.join(needs, how="cross").filter(window.is_between(0, AFTER - 1))
        hits = hits.group_by(*keys, "need").agg(hit=pl.col("n").sum())
        return (
            total.join(needs, how="cross")
            .join(hits, on=[*keys, "need"], how="left")
            .select(*keys, "need", pl.col("hit").fill_null(0).alias(f"{name}_hit"), pl.col("all").alias(f"{name}_all"))
        )

    average = pl.col("cat_hit") / pl.col("cat_all")
    return (
        rows.with_columns(pl.col("need").cast(pl.Int32))
        .join(share(["cat"], "cat"), on=["cat", "need"], how="left")
        .join(share(["trip_b", "place"], "own"), on=["trip_b", "place", "need"], how="left")
        .with_columns(
            chance=(
                (pl.col("own_hit").fill_null(0) + PSEUDO * average) / (pl.col("own_all").fill_null(0) + PSEUDO)
            ).clip(0.002, 0.9)
        )
        .drop("cat_hit", "cat_all", "own_hit", "own_all")
    )


def posterior(rows: pl.DataFrame, rounds: int = 40) -> tuple[pl.DataFrame, pl.DataFrame]:
    """Belief that b waits for a, per recurring pair, and the learned share of waiting pairs per category pair."""
    yes = (STAYS_CONSISTENT / pl.col("chance")).log()
    no = ((1 - STAYS_CONSISTENT) / (1 - pl.col("chance"))).log()
    group = ["cat_a", "cat"]
    pairs = (
        rows.with_columns(gain=pl.when("waited").then(yes).otherwise(no))
        .group_by("trip", "trip_b", "place", *group)
        .agg(pl.col("gain").sum(), pl.col("waited").sum(), n=pl.len(), longest=pl.col("need").filter("waited").max())
    )
    prior = pairs.select(group).unique().with_columns(prior=pl.lit(0.02))
    belief = 1 / (1 + (-((pl.col("prior") / (1 - pl.col("prior"))).log() + pl.col("gain")).clip(-50, 50)).exp())
    for _ in range(rounds):
        known = pairs.join(prior, on=group).with_columns(belief=belief)
        prior = known.group_by(group).agg(prior=(pl.col("belief").sum() + 0.02) / (pl.len() + 1))
    return pairs.join(prior, on=group).with_columns(belief=belief), prior
