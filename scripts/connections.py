"""Do trains wait for connections? Learned on training days, checked on August -> results/connections.json."""

import json

import polars as pl

from domino import connections, paths, runs
from fit import TRAIN_DAYS, days_of, spread, usable


def read(days: list, place_of: pl.DataFrame, linked: pl.DataFrame) -> tuple[pl.DataFrame, pl.DataFrame]:
    rows, seen = [], []
    for day in days:
        stops = runs.clean(runs.load(day), place_of)
        rows.append(connections.informative(stops, linked))
        seen.append(connections.departures(stops))
    keys = ["trip_b", "place", "cat", "dd"]
    return pl.concat(rows), pl.concat(seen).group_by(keys).agg(pl.col("n").sum())


def main() -> None:
    place_of = pl.read_parquet(paths.DATA / "places.parquet").select("place", eva="evas").explode("eva")
    linked = pl.read_parquet(paths.MODEL / "turnarounds.parquet").filter(pl.col("belief") > 0.5)
    linked = linked.select("trip", "trip_b")
    train, check = usable("train"), days_of("val")
    rows, seen = read(spread(train, TRAIN_DAYS), place_of, linked)
    rows = connections.chance(rows, seen)
    pairs, prior = connections.posterior(rows)
    later, _ = read(check, place_of, linked)
    later = connections.chance(later, seen).join(
        pairs.select("trip", "trip_b", "place", "belief"), on=["trip", "trip_b", "place"]
    )

    def rates(table: pl.DataFrame) -> dict:
        return {
            "events": table.height,
            "waited": round(table["waited"].mean() or 0, 4),
            "expected_by_chance": round(table["chance"].mean() or 0, 4),
        }

    believed = pairs.filter(pl.col("belief") > 0.5)
    believed.write_parquet(paths.MODEL / "connections.parquet")
    result = {
        "train": rates(rows),
        "pairs": pairs.height,
        "pairs_believed": believed.height,
        "share_waiting": {f"{a}->{b}": round(p, 4) for a, b, p in prior.sort("cat_a", "cat").iter_rows()},
        "august_believed_pairs": rates(later.filter(pl.col("belief") > 0.5)),
        "august_other_pairs": rates(later.filter(pl.col("belief") <= 0.5)),
    }
    (paths.RESULTS / "connections.json").write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
