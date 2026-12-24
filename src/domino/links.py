"""Which run hands its train to which: turnarounds inferred from platforms and tested against history.

The archive publishes such a link for well under 1 % of stops. For the rest: a run ends at a platform, and the next run
from that platform starts there. That is a candidate. History then decides: on days when the first run came in after
the second one should have left, did the second one wait?
"""

import polars as pl

MAX_LAYOVER = 120
MIN_TURN = {0: 8.0, 1: 4.0, 2: 3.0}  # starting values, minutes
STAYS_CONSISTENT = 0.96  # share of informative days that look linked if the link is real (reporting is not perfect)


def candidates(stops: pl.DataFrame, platforms: pl.DataFrame) -> pl.DataFrame:
    """Pairs (a ends, b starts) at one platform with nothing planned in between.

    platforms: trip, start, seq, platform. Returns trip/start of both runs, planned times and delays.
    """
    at = stops.join(platforms, on=["trip", "start", "seq"], how="inner").with_columns(
        use=pl.coalesce("pd", "pa"), track=pl.col("platform").str.extract(r"^(\d+)").fill_null(pl.col("platform"))
    )
    # Every use of the platform in planned order; a link needs an ending run directly followed by a starting one.
    order = at.sort("place", "track", "use", pl.col("last"), descending=[False, False, False, True])
    ahead = pl.all().shift(-1).over("place", "track").name.suffix("_b")
    return (
        order.with_columns(ahead)
        .filter(pl.col("last") & pl.col("first_b") & ~pl.col("first") & (pl.col("cat") == pl.col("cat_b")))
        .with_columns(layover=pl.col("pd_b") - pl.col("pa"))
        .filter(pl.col("layover").is_between(1, MAX_LAYOVER))
        .select(
            "trip", "start", "trip_b", "start_b", "place", "cat", "layover", "ca", "cd_b", "seq", "seq_b",
            pa="pa", pd="pd_b", da="da", dd="dd_b", same_type=pl.col("type") == pl.col("type_b"),
        )
    )  # fmt: skip


def evidence(pairs: pl.DataFrame, origin_delays: pl.DataFrame) -> pl.DataFrame:
    """Per pair and day: did the second run behave as if it waited, on days when that can be told?

    Informative: the first run arrived so late that a linked second run could not leave within a minute of its time.
    `gain` is the log likelihood ratio of "linked" against "unrelated": an unrelated run is that late only by chance,
    and the chance is read from the delays of all starting runs of the category (origin_delays: cat, dd, share_later).
    """
    arrived = pl.col("pa") + pl.col("da")
    left = pl.col("pd") + pl.col("dd")
    rows = (
        pairs.filter(~pl.col("ca") & ~pl.col("cd_b"))
        .with_columns(need=arrived + pl.col("cat").replace_strict(MIN_TURN, return_dtype=pl.Float64) - pl.col("pd"))
        .filter(pl.col("need") >= 2)
        .with_columns(waited=left >= arrived + 1, reach=(arrived + 1 - pl.col("pd")).clip(1, 60).cast(pl.Int32))
        .join(origin_delays, left_on=["cat", "reach"], right_on=["cat", "dd"], how="left")
        .with_columns(chance=pl.col("share_later").fill_null(0.01).clip(0.005, 0.8))
    )
    yes = (STAYS_CONSISTENT / pl.col("chance")).log()
    no = ((1 - STAYS_CONSISTENT) / (1 - pl.col("chance"))).log()
    return rows.with_columns(gain=pl.when("waited").then(yes).otherwise(no))


def share_later(starts: pl.DataFrame) -> pl.DataFrame:
    """starts: cat, dd of all starting runs. Share of runs at least `dd` minutes late, for dd = 1..60."""
    counts = starts.with_columns(pl.col("dd").clip(0, 60).cast(pl.Int32)).group_by("cat", "dd").agg(n=pl.len())
    grid = counts.select("cat").unique().join(pl.DataFrame({"dd": range(61)}, schema={"dd": pl.Int32}), how="cross")
    return (
        grid.join(counts, on=["cat", "dd"], how="left")
        .with_columns(pl.col("n").fill_null(0))
        .sort("cat", "dd", descending=[False, True])
        .with_columns(share_later=pl.col("n").cum_sum().over("cat") / pl.col("n").sum().over("cat"))
        .select("cat", "dd", "share_later")
    )


def layover_bucket() -> pl.Expr:
    """0 for up to 5 minutes, then steps at 10, 20, 40 and 70."""
    return sum((pl.col("layover") > edge).cast(pl.Int8) for edge in (5, 10, 20, 40, 70))


def posterior(pairs: pl.DataFrame, proof: pl.DataFrame, rounds: int = 25) -> pl.DataFrame:
    """Belief per recurring pair, with the prior per category and layover learned by expectation maximisation."""
    counts = proof.group_by("trip", "trip_b").agg(
        gain=pl.col("gain").sum(), waited=pl.col("waited").sum(), informative=pl.len()
    )
    table = (
        pairs.group_by("trip", "trip_b")
        .agg(pl.col("cat", "layover", "same_type", "place").first(), days=pl.len())
        .join(counts, on=["trip", "trip_b"], how="left")
        .with_columns(pl.col("waited", "informative", "gain").fill_null(0), bucket=layover_bucket())
    )
    group = ["cat", "bucket"]
    prior = table.select(group).unique().with_columns(prior=pl.lit(0.6))
    belief = 1 / (1 + (-((pl.col("prior") / (1 - pl.col("prior"))).log() + pl.col("gain")).clip(-50, 50)).exp())
    for _ in range(rounds):
        known = table.filter(pl.col("informative") > 0).join(prior, on=group).with_columns(belief=belief)
        # Ten pseudo pairs at 0.6 keep thin groups from running to 0 or 1.
        prior = known.group_by(group).agg(prior=(pl.col("belief").sum() + 6) / (pl.len() + 10))
    return (
        table.join(prior, on=group, how="left").with_columns(pl.col("prior").fill_null(0.6)).with_columns(belief=belief)
    )


def turn_times(proof: pl.DataFrame, belief: pl.DataFrame) -> dict[int, float]:
    """Shortest usual turnaround per category: lower quartile of the real one when the first run came in late."""
    sure = belief.filter(pl.col("belief") > 0.9).select("trip", "trip_b")
    took = (
        proof.join(sure, on=["trip", "trip_b"])
        .filter(pl.col("waited"))
        .with_columns(turn=pl.col("pd") + pl.col("dd") - pl.col("pa") - pl.col("da"))
    )
    fitted = dict(took.group_by("cat").agg(pl.col("turn").quantile(0.35)).iter_rows())
    return MIN_TURN | fitted
