"""Build .cache/days/*.parquet and data/days.parquet (which days are usable). Usage: ingest.py [YYYY-MM ...]"""

import sys

import polars as pl

from domino import ingest, paths, quality


def main() -> None:
    months = sys.argv[1:] or sorted(p.stem[5:] for p in paths.RAW.glob("data-????-??.parquet"))
    for month in months:
        days = ingest.ingest_month(paths.RAW / f"data-{month}.parquet", paths.DAYS)
        print(month, len(days), "operating days", flush=True)
    shares = pl.concat(
        quality.zero_shares(pl.read_parquet(p, columns=["day", "pa", "pd", "aa", "ad"]))
        for p in sorted(paths.DAYS.glob("*.parquet"))
    )
    verdict = quality.judge_days(shares).with_columns(
        split=pl.col("day").map_elements(quality.split_of, return_dtype=pl.String)
    )
    paths.DATA.mkdir(exist_ok=True)
    verdict.write_csv(paths.DATA / "days.csv")
    print(verdict.group_by("split", "usable").len().sort("split", "usable"))


if __name__ == "__main__":
    main()
