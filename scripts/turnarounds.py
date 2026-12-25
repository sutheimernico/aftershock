"""Are the inferred turnarounds right? Checked on August, which no belief was learned from -> results/turnarounds.json

1. Where a run-to-run link is published, does the platform rule name the same run?
2. When the first run came in too late, did the second one wait, for believed pairs and for all starting runs by chance?
"""

import json

import polars as pl

from domino import links, paths, runs
from fit import PLATFORMS, days_of


def main() -> None:
    place_of = pl.read_parquet(paths.DATA / "places.parquet").select("place", eva="evas").explode("eva")
    belief = pl.read_parquet(paths.MODEL / "turnarounds.parquet")
    known = belief.select("trip", "trip_b", "belief")
    published, named, agree = 0, 0, 0
    rows, starts, totals = [], [], []
    for day in days_of("val"):
        stops = runs.legs_of(runs.clean(runs.load(day), place_of))
        platforms = pl.read_parquet(PLATFORMS / f"{day}.parquet").with_columns(pl.col("platform").cast(pl.String))
        found = links.candidates(stops, platforms).join(known, on=["trip", "trip_b"], how="left")
        begins = stops.filter("first").select("trip", "start")
        truth = platforms.filter(pl.col("from_trip").is_not_null()).join(begins, on=["trip", "start"])
        ends = stops.filter("last").select(from_trip="trip", from_start="start")
        truth = truth.join(ends, on=["from_trip", "from_start"]).select("trip", "start", "from_trip", "from_start")
        both = truth.join(found, left_on=["trip", "start"], right_on=["trip_b", "start_b"], suffix="_a")
        published += truth.height
        named += both.height
        agree += both.filter(
            (pl.col("trip_a") == pl.col("from_trip")) & (pl.col("start_a") == pl.col("from_start"))
        ).height
        rows.append(found)
        starts.append(stops.filter(pl.col("first") & ~pl.col("cd")).select("cat", "dd"))
        totals.append((begins.height, found.height, found.filter(pl.col("belief") > 0.5).height))
    proof = links.evidence(pl.concat(rows), links.share_later(pl.concat(starts)))

    def waited(table: pl.DataFrame) -> dict:
        names = {0: "long_distance", 1: "regional", 2: "s_bahn"}
        return {
            names[cat]: {"late_arrivals": n, "waited": round(w, 3), "by_chance": round(c, 3)}
            for cat, n, w, c in table.group_by("cat")
            .agg(n=pl.len(), w=pl.col("waited").mean(), c=pl.col("chance").mean())
            .sort("cat")
            .iter_rows()
        }

    count = len(totals)
    result = {
        "days": count,
        "runs_per_day": round(sum(t[0] for t in totals) / count),
        "platform_candidates_per_day": round(sum(t[1] for t in totals) / count),
        "believed_per_day": round(sum(t[2] for t in totals) / count),
        "published_links": published,
        "published_with_candidate": named,
        "same_run_named": agree,
        "agreement": round(agree / max(named, 1), 4),
        "believed_pairs": waited(proof.filter(pl.col("belief") > 0.5)),
        "rejected_pairs": waited(proof.filter(pl.col("belief") <= 0.5)),
    }
    (paths.RESULTS / "turnarounds.json").write_text(json.dumps(result, indent=1) + "\n")
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
