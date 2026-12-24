"""Plan archive -> .cache/platforms/<day>.parquet: platform of every stop and published run-to-run transitions."""

import sys

import polars as pl

from domino import ingest, paths

OUT = paths.CACHE / "platforms"
COLUMNS = [
    "id",
    "train_type",
    "arrival_planned_platform",
    "departure_planned_platform",
    "departure_transition",
]


def month_table(path) -> pl.DataFrame:
    source = pl.col("departure_transition").str.extract_groups(r"^(-?\d+)-(\d{10})-\d+$")
    start = pl.col("start").dt.hour().cast(pl.Int32) * 60 + pl.col("start").dt.minute()
    from_start = source.struct[1].str.to_datetime("%y%m%d%H%M", strict=False)
    return (
        ingest.parse_ids(pl.scan_parquet(path).select(COLUMNS).filter(~pl.col("train_type").is_in(ingest.BUS_TYPES)))
        .select(
            day=pl.col("start").dt.date(),
            trip="trip",
            start=start,
            seq=pl.col("id").str.extract(r"-(\d+)$").cast(pl.Int16),
            platform=pl.coalesce("departure_planned_platform", "arrival_planned_platform").cast(pl.Categorical),
            from_trip=source.struct[0].cast(pl.Int64, strict=False),
            from_start=from_start.dt.hour().cast(pl.Int32) * 60 + from_start.dt.minute(),
        )
        .unique(["day", "trip", "start", "seq"], keep="any")
        .collect(engine="streaming")
    )


def main() -> None:
    OUT.mkdir(exist_ok=True, parents=True)
    months = sys.argv[1:] or sorted(p.stem[5:] for p in (paths.CACHE / "plan").glob("plan-????-??.parquet"))
    for month in months:
        table = month_table(paths.CACHE / "plan" / f"plan-{month}.parquet")
        for (day,), rows in table.partition_by("day", as_dict=True).items():
            if f"{day:%Y-%m}" == month:
                rows.drop("day").write_parquet(OUT / f"{day}.parquet")
        print(month, table.height, table["from_trip"].is_not_null().sum(), "published transitions", flush=True)


if __name__ == "__main__":
    main()
