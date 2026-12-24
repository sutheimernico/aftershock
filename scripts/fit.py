"""Learn all constants from training days and write the packs. Test and validation days are never read for fitting.

Steps: run and dwell minima, headways, turnaround beliefs, then residual tables from the engine's own explanation of
training days. Usage: fit.py [--train-days N] [--noise-days N]
"""

import argparse
import datetime as dt
import json
import subprocess
import time

import numpy as np
import polars as pl

from domino import assemble, links, noise, pack, paths, runs, tables

PACKS = paths.CACHE / "packs"
ENGINE = paths.ROOT / "engine/target/release/domino"
PLATFORMS = paths.CACHE / "platforms"


def usable(split: str) -> list[dt.date]:
    days = pl.read_csv(paths.DATA / "days.csv", try_parse_dates=True).filter((pl.col("split") == split) & "usable")
    return [d for d in days["day"].sort().to_list() if (PLATFORMS / f"{d}.parquet").exists()]


def spread(days: list, count: int) -> list:
    """`count` days evenly over the period."""
    if len(days) <= count:
        return days
    return [days[i] for i in np.linspace(0, len(days) - 1, count).round().astype(int)]


def fit_noise() -> None:
    """Let the engine explain the packed training days and store what it cannot explain as residual tables."""
    residual_dir = paths.CACHE / "residuals"
    residual_dir.mkdir(exist_ok=True)
    files = sorted((PACKS / "train").glob("*.bin"))
    subprocess.run([ENGINE, "residuals", PACKS / "net.bin", residual_dir, *files], check=True)
    parts = []
    for file in files:
        r = pack.load(residual_dir / file.name)
        stops = pl.read_parquet(file.with_suffix(".parquet"), columns=["run_class", "dwell_class"])
        at, arrival = r["stop"], r["arrival"] == 1
        # An arrival is explained by the leg that leads to it, which belongs to the stop before.
        group = np.where(arrival, stops["run_class"].to_numpy()[at - 1], stops["dwell_class"].to_numpy()[at])
        parts.append((arrival, group, r["before"] >= 30, np.where(r["behind"] == 1, 0, r["residual"])))
    arrival, group, late, residual = (np.concatenate(c) for c in zip(*parts, strict=True))
    pools = np.load(paths.MODEL / "pools.npz")
    of, stacked = {}, {}
    for name, rows in (("run", arrival), ("dwell", ~arrival)):
        of[name], stacked[name] = noise.fit(
            group[rows], pools[name][group[rows]], late[rows], residual[rows], pools[name]
        )
    net = pack.load(PACKS / "net.bin") | {
        "run_noise": of["run"],
        "dwell_noise": (of["dwell"] + len(stacked["run"])).astype(np.uint16),
        "noise": np.concatenate([stacked["run"], stacked["dwell"]]).ravel(),
    }
    pack.save(PACKS / "net.bin", net)
    print(len(residual), "residuals,", {k: len(v) for k, v in stacked.items()}, "tables")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--train-days", type=int, default=120)
    parser.add_argument("--noise-days", type=int, default=48)
    parser.add_argument("--tree-days", type=int, default=40)
    parser.add_argument("--noise-only", action="store_true", help="refit the residual tables on existing packs")
    args = parser.parse_args()
    if args.noise_only:
        return fit_noise()
    began = time.time()

    def log(*text: object) -> None:
        print(f"{time.time() - began:6.0f}s", *text, flush=True)

    places = pl.read_parquet(paths.DATA / "places.parquet")
    encoder = assemble.Encoder(
        places, pl.read_parquet(paths.MODEL / "legs.parquet"), pl.read_parquet(paths.DATA / "sections.parquet")
    )
    place_of = places.select("place", eva="evas").explode("eva")
    first_section = encoder.first_sections()
    train = spread(usable("train"), args.train_days)
    log(len(train), "training days", train[0], "to", train[-1])

    run_keys, dwell_keys = ["place", "to", "cat"], ["place", "cat"]
    late_runs, late_dwells, run_plans, dwell_plans, gaps, pairs, origins = [], [], [], [], [], [], []
    for day in train:
        stops = runs.legs_of(runs.clean(runs.load(day), place_of))
        run, dwell = tables.run_samples(stops), tables.dwell_samples(stops)
        late_runs.append(run.filter(tables.is_late()).with_columns(day=pl.lit(day)))
        late_dwells.append(dwell.filter(tables.is_late()))
        run_plans.append(run.group_by(run_keys).agg(pl.col("planned").median()))
        dwell_plans.append(dwell.group_by(dwell_keys).agg(pl.col("planned").median()))
        gaps.append(tables.departure_gaps(stops, first_section))
        platforms = pl.read_parquet(PLATFORMS / f"{day}.parquet").with_columns(pl.col("platform").cast(pl.String))
        pairs.append(links.candidates(stops, platforms).with_columns(day=pl.lit(day)))
        origins.append(stops.filter(pl.col("first") & ~pl.col("cd")).select("cat", "dd"))
    log("training days read")

    runs_late = pl.concat(late_runs)
    run_table = tables.shrunk_minimum(
        runs_late, pl.concat(run_plans).group_by(run_keys).agg(pl.col("planned").median()), run_keys
    )
    dwell_table = tables.shrunk_minimum(
        pl.concat(late_dwells), pl.concat(dwell_plans).group_by(dwell_keys).agg(pl.col("planned").median()), dwell_keys
    )
    headway = tables.headways(
        pl.concat(gaps).group_by("section", "gap").agg(pl.col("n").sum()), encoder.sections.height * 2
    )
    unused = tables.unused_slack(runs_late, run_table)
    log("headway known for", int((headway > 0).sum()), "of", len(headway), "directed sections")

    all_pairs = pl.concat(pairs)
    proof = links.evidence(all_pairs, links.share_later(pl.concat(origins)))
    belief = links.posterior(all_pairs, proof)
    turn = links.turn_times(proof, belief)
    belief.write_parquet(paths.MODEL / "turnarounds.parquet")
    log(belief.height, "platform pairs,", belief.filter(pl.col("belief") > 0.5).height, "believed; turn times", turn)

    rows = rows_of_class = encoder.set_run_classes(run_table)
    # A leg never met in training gets no slack: the engine caps the minimum at the scheduled time.
    run_min = np.full(encoder.run_classes, 60000, np.uint16)
    run_min[rows["run_class"].to_numpy()] = np.round(rows["minimum"].to_numpy() * 10).clip(0, 60000)
    dwell_min = np.zeros(encoder.dwell_classes, np.uint16)
    rows = dwell_table.with_columns(c=assemble.ORIGIN_CLASSES + pl.col("place") * 3 + pl.col("cat").cast(pl.Int32))
    dwell_min[rows["c"].to_numpy()] = np.round(rows["minimum"].to_numpy() * 10).clip(0, 60000)
    fitted = {
        "headway": headway,
        "run_min": run_min,
        "dwell_min": dwell_min,
        "unused_slack": unused,
        "run_noise": np.zeros(encoder.run_classes, np.uint16),
        "dwell_noise": np.zeros(encoder.dwell_classes, np.uint16),
        "noise": np.zeros(2 * noise.BINS, np.int16),
    }
    pack.save(PACKS / "net.bin", encoder.net_arrays(fitted))

    # Days for the tree models of the benchmark never contribute to the network's own constants.
    unseen = [d for d in usable("train") if d not in train]
    chosen = {
        "train": spread(train, args.noise_days),
        "tree": spread(unseen, args.tree_days),
        "val": usable("val"),
        "test": usable("test"),
    }
    for split, days in chosen.items():
        for day in days:
            stops = encoder.add_classes(runs.legs_of(runs.clean(runs.load(day), place_of)).with_row_index("index"))
            platforms = pl.read_parquet(PLATFORMS / f"{day}.parquet").with_columns(pl.col("platform").cast(pl.String))
            day_links = assemble.day_turnarounds(stops, platforms, belief, turn)
            pack.save(PACKS / split / f"{day}.bin", assemble.day_arrays(stops, day_links))
            keep = [
                "index",
                "run",
                "i",
                "trip",
                "start",
                "seq",
                "type",
                "number",
                "line",
                "cat",
                "place",
                "to",
                "extra",
            ]
            stops.select(*keep, "pa", "pd", "da", "dd", "ca", "cd", "run_class", "dwell_class").write_parquet(
                PACKS / split / f"{day}.parquet"
            )
        log(split, len(days), "days packed")

    planned = np.digitize(run_min.astype(int), [20, 40, 80, 200])  # pool by category and length of the run
    run_pool = np.concatenate([[0, 1, 2], rows_of_class["cat"].to_numpy()]) * 5 + planned
    dwell_pool = np.concatenate([[0, 1, 2], np.arange(encoder.dwell_classes - 3) % 3 + 3])
    np.savez(paths.MODEL / "pools.npz", run=run_pool, dwell=dwell_pool)
    fit_noise()
    log("residual tables written")
    summary = {
        "train_days": [str(d) for d in train],
        "noise_days": len(chosen["train"]),
        "sections_with_headway": int((headway > 0).sum()),
        "directed_sections": len(headway),
        "turn_minutes": {str(k): round(v, 1) for k, v in turn.items()},
        "platform_pairs": belief.height,
        "pairs_believed": belief.filter(pl.col("belief") > 0.5).height,
        "unused_slack_quantiles": (unused / 256).round(2).tolist(),
    }
    paths.RESULTS.mkdir(exist_ok=True)
    (paths.RESULTS / "fit.json").write_text(json.dumps(summary, indent=1) + "\n")
    log("done")


if __name__ == "__main__":
    main()
