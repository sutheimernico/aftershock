"""Forecast benchmark on unseen days. Every model sees the same information: events that happened by the
snapshot time, and that others are overdue.

    benchmark.py simulate [variant]   run the engine for all days that are needed (heavy)
    benchmark.py score                train trees, calibrate on August, score September and October -> results/

Days are strictly separated: network constants (fit days) | tree models (other days of the training period) |
calibration (August) | test (September, October).

Two test sets. `test` was scored once before a programming error was found through that score (results/first_score/), so
its second score is no longer untouched. `confirm` was frozen in results/confirmation_days.json before the second run.
"""

import datetime as dt
import functools
import json
import subprocess
import sys
import time

import lightgbm as lgb
import numpy as np
import polars as pl

from domino import pack, paths, runs, scoring
from fit import ENGINE, HISTORY, PACKS, TRAIN_DAYS, days_of, spread, usable

SNAPSHOTS = [7 * 60, 10 * 60 + 30, 14 * 60, 17 * 60, 20 * 60]
HORIZON, SAMPLES = 150, 100
OUT = paths.CACHE / "forecasts"
VARIANTS = {"full": "th", "no_turnarounds": "h", "run_only": "-"}
STEP = {"tree": 2, "val": 2, "test": 3}  # every nth packed day, chosen by the calendar
FOLDER = {"confirm": "test"}  # where the packed days of a set lie, if not under its own name
# Errors in the engine or the fit that measurements revealed, with the commit that fixed them.
FIXED = {
    "9b28cf2": "headways were learned from departures only; found before any test score on a closure that never died out",
    "8ed21ba": "a train between two stops queued behind trains seen after it; found through the first test score",
}
KEEP = 4  # one in KEEP events is scored; chosen by position, not by outcome
PIECE = 420  # seconds after which simulate makes room for others on a shared machine
BEGAN = time.time()


def log(*text: object) -> None:
    print(f"{time.time() - BEGAN:6.0f}s", *text, flush=True)


def days_for(split: str) -> list:
    if split == "confirm":
        frozen = json.loads((paths.RESULTS / "confirmation_days.json").read_text())["days"]
        return [dt.date.fromisoformat(d) for d in frozen]
    return days_of(split)[:: STEP[split]]


def simulated() -> list[str]:
    """Variants that are complete: the score can be read before all ablations have run."""
    done = lambda v: all((OUT / v / s / f"{d}.bin").exists() for s in ("val", "test") for d in days_for(s))  # noqa: E731
    return [v for v in VARIANTS if done(v)]


def simulate(only: str | None = None) -> None:
    """Skips days done with this fit and this engine. Exits with 3 when its time is up and days are left."""
    fitted_at = max((PACKS / "net.bin").stat().st_mtime, ENGINE.stat().st_mtime)
    # The full model first: without the ablations there is still a benchmark.
    for variant, features in VARIANTS.items():
        if only not in (variant, None):
            continue
        for split in ("tree", "val", "test", "confirm"):
            if variant != "full" and split in ("tree", "confirm"):
                continue
            folder = FOLDER.get(split, split)
            target = OUT / variant / folder
            target.mkdir(parents=True, exist_ok=True)
            old = [
                d for d in days_for(split) if not (f := target / f"{d}.bin").exists() or f.stat().st_mtime < fitted_at
            ]
            times = ",".join(map(str, SNAPSHOTS))
            for at in range(0, len(old), 3):
                if time.time() - BEGAN > PIECE:
                    sys.exit(3)
                files = [PACKS / folder / f"{d}.bin" for d in old[at : at + 3]]
                subprocess.run(
                    [
                        ENGINE,
                        "forecast",
                        PACKS / "net.bin",
                        target,
                        times,
                        str(HORIZON),
                        str(SAMPLES),
                        features,
                        *files,
                    ],
                    check=True,
                )
                log(split, variant, at + len(files), "of", len(old), "days")


def history() -> tuple[pl.DataFrame, pl.DataFrame]:
    """Usual arrival delay, from fit days only: per train and stop, and per line, place and hour."""
    train = spread(usable("train"), TRAIN_DAYS)
    seen = pl.concat(pl.scan_parquet(HISTORY / f"{d}.parquet") for d in train)

    def usual(prefix: str) -> list[pl.Expr]:
        return [pl.col("da").quantile(q).cast(pl.Float32).alias(f"{prefix}{round(q * 100)}") for q in (0.5, 0.9)]

    by_train = seen.group_by("trip", "seq").agg(*usual("train"), n=pl.len())
    by_line = seen.group_by("type", "line", "place", hour=pl.col("pa") // 60).agg(*usual("line"))
    return by_train.filter(pl.col("n") >= 5).collect(engine="streaming"), by_line.collect(engine="streaming")


@functools.cache
def silent_lines() -> pl.DataFrame:
    """Lines that practically never reported a delay in training: without live data there is nothing to score."""
    train = spread(usable("train"), TRAIN_DAYS)
    share = (
        pl.concat(pl.scan_parquet(HISTORY / f"{d}.parquet").select("type", "line", "da") for d in train)
        .group_by("type", "line")
        .agg(moving=(pl.col("da") != 0).mean(), n=pl.len())
    )
    return share.filter((pl.col("moving") < runs.REAL_TIME_MIN) & (pl.col("n") >= 200)).select("type", "line").collect()


def snapshot_rows(split: str, day, run_min: np.ndarray, variants: list[str]) -> pl.DataFrame:
    """One row per arrival that lay ahead at a snapshot: truth, what was known then, engine quantiles."""
    stops = pl.read_parquet(PACKS / split / f"{day}.parquet").with_columns(
        # Technical minimum of the leg that ends here, capped by the timetable like in the engine.
        leg_min=pl.Series(run_min[pl.read_parquet(PACKS / split / f"{day}.parquet")["run_class"].to_numpy()] / 10)
    )
    stops = stops.with_columns(
        leg_slack=(pl.col("pa") - pl.col("pd").shift(1) - pl.col("leg_min").shift(1)).clip(0).over("run").fill_null(0),
    ).with_columns(slack_sum=pl.col("leg_slack").cum_sum().over("run"))
    parts = []
    for name in variants:
        r = pack.load(OUT / name / split / f"{day}.bin")
        parts.append(
            pl.DataFrame({"now": r["now"], "index": r["stop"].astype(np.uint32), "arrival": r["arrival"]})
            .with_columns(
                *(pl.Series(f"{name}_{q}", r[f"q{q}"] / 10, dtype=pl.Float32) for q in ("10", "25", "50", "75", "90"))
            )
            .filter(pl.col("arrival") == 1)
            .drop("arrival")
        )
    rows = parts[0]
    for other in parts[1:]:
        rows = rows.join(other, on=["now", "index"])
    rows = rows.filter((pl.col("index") * 2654435761 % 1000) < 1000 // KEEP)

    known = []
    for now in SNAPSHOTS:
        # Last event of every run that happened by `now`, and the first one that had not.
        events = pl.concat(
            [
                stops.select("run", "i", k=pl.lit(0), plan="pa", late="da", off="ca", slack="slack_sum"),
                stops.select("run", "i", k=pl.lit(1), plan="pd", late="dd", off="cd", slack="slack_sum"),
            ]
        ).filter(pl.col("plan").is_not_null() & ~pl.col("off"))
        past = events.with_columns(at=pl.col("plan") + pl.col("late")).filter(pl.col("at") <= now)
        last = past.sort("run", "i", "k").group_by("run", maintain_order=True).last()
        # The first event after that which has not been reported: how long is it overdue?
        order = pl.col("i") * 2 + pl.col("k")
        missing = (
            events.join(last.select("run", done=order), on="run", how="left")
            .filter(order > pl.col("done").fill_null(-1))
            .group_by("run")
            .agg(overdue=(now - pl.col("plan").sort_by(order).first()).clip(0))
        )
        known.append(
            missing.join(
                last.select("run", seen="i", seen_late="late", seen_slack="slack", seen_at="at"), on="run", how="left"
            ).with_columns(now=pl.lit(now, pl.Int16))
        )
    return (
        rows.join(stops, on="index")
        .filter(~pl.col("ca") & ~pl.col("extra") & pl.col("da").is_not_null())
        .join(pl.concat(known), on=["run", "now"], how="left")
        .with_columns(
            day=pl.lit(day),
            truth=pl.col("da").cast(pl.Float32),
            ahead=(pl.col("pa") - pl.col("now")).cast(pl.Float32),
            running=pl.col("seen").is_not_null(),
            late=pl.max_horizontal(pl.col("seen_late").fill_null(0), pl.col("overdue").fill_null(0)).cast(pl.Float32),
            overdue=pl.col("overdue").fill_null(0).cast(pl.Float32),
            stops_ahead=(pl.col("i") - pl.col("seen").fill_null(0)).cast(pl.Float32),
            slack_ahead=(pl.col("slack_sum") - pl.col("seen_slack").fill_null(0)).cast(pl.Float32),
            since=(pl.col("now") - pl.col("seen_at")).fill_null(-1).cast(pl.Float32),
            weekday=pl.lit(day.weekday(), pl.Float32),
            hour=pl.col("pa") / 60,
        )
        .select(
            "day", "now", "index", "run", "trip", "seq", "type", "line", "place", "cat", "pa", "truth", "ahead",
            "running", "late", "overdue", "stops_ahead", "slack_ahead", "since", "weekday", "hour",
            *(c for c in rows.columns if c not in ("now", "index")),
        )
    )  # fmt: skip


OWN = [
    "cat", "ahead", "running", "late", "overdue", "stops_ahead", "slack_ahead", "since", "weekday", "hour",
    "train50", "train90", "line50", "line90",
]  # fmt: skip


def with_history(rows: pl.DataFrame, by_train: pl.DataFrame, by_line: pl.DataFrame) -> pl.DataFrame:
    return (
        rows.with_columns(h=pl.col("pa") // 60)
        .join(by_train, on=["trip", "seq"], how="left")
        .join(by_line, left_on=["type", "line", "place", "h"], right_on=["type", "line", "place", "hour"], how="left")
        .join(silent_lines(), on=["type", "line"], how="anti")
        .with_columns(usual=pl.coalesce("train50", "line50").fill_null(1.0))
    )


def matrix(rows: pl.DataFrame, features: list[str]) -> np.ndarray:
    return rows.select(pl.col(features).cast(pl.Float32)).to_numpy()


def train_trees(rows: pl.DataFrame, features: list[str]) -> list[lgb.Booster]:
    data = lgb.Dataset(matrix(rows, features), rows["truth"].to_numpy(), feature_name=features, free_raw_data=False)
    base = {
        "objective": "quantile", "learning_rate": 0.08, "num_leaves": 127, "min_data_in_leaf": 300,
        "feature_fraction": 0.8, "bagging_fraction": 0.7, "bagging_freq": 1, "verbose": -1, "num_threads": 4, "seed": 1,
    }  # fmt: skip
    return [lgb.train(base | {"alpha": float(a)}, data, 300) for a in scoring.LEVELS]


def score() -> None:
    run_min = pack.load(PACKS / "net.bin")["run_min"].astype(float)
    by_train, by_line = history()
    log("history of", by_train.height, "train stops")
    variants = simulated()
    everything = {"tree": ["full"], "val": variants, "test": variants, "confirm": ["full"]}
    days = {split: days_for(split) for split in everything}
    rows = {
        split: with_history(
            pl.concat(snapshot_rows(FOLDER.get(split, split), d, run_min, everything[split]) for d in days[split]),
            by_train,
            by_line,
        )
        for split in days
    }
    for split, table in rows.items():
        log(split, len(days[split]), "days", table.height, "events")

    quantile_columns = lambda name: [f"{name}_{q}" for q in ("10", "25", "50", "75", "90")]  # noqa: E731
    network = OWN + quantile_columns("full")
    trees = {"trees": (OWN, train_trees(rows["tree"], OWN)), "hybrid": (network, train_trees(rows["tree"], network))}
    log("trees trained")

    def predict(table: pl.DataFrame) -> dict[str, np.ndarray]:
        flat = lambda column: np.repeat(table[column].to_numpy()[:, None], 5, 1)  # noqa: E731
        out = {"persistence": flat("late"), "historical_median": flat("usual")}
        for name in variants:
            if f"{name}_50" not in table.columns:
                continue
            out[f"network_{name}"] = table.select(quantile_columns(name)).to_numpy()
        for name, (features, models) in trees.items():
            x = matrix(table, features)
            out[name] = np.stack([m.predict(x) for m in models], 1)
        return out

    def groups(table: pl.DataFrame) -> tuple[np.ndarray, np.ndarray]:
        horizon = scoring.horizon_of(table["ahead"].to_numpy())
        late = np.digitize(table["late"].to_numpy(), [3, 10]) + 3 * table["running"].to_numpy()
        return horizon, horizon * 10 + late

    val = rows["val"]
    _, val_group = groups(val)
    raw_val, truth_val = predict(val), val["truth"].to_numpy()
    shifts = {name: scoring.fit_shifts(truth_val, q, val_group) for name, q in raw_val.items()}

    def measure(test: pl.DataFrame, file: str) -> dict[str, np.ndarray]:
        horizon, test_group = groups(test)
        raw_test, truth = predict(test), test["truth"].to_numpy()
        day = test["day"].cast(pl.String).to_numpy()
        calibrated = {name: scoring.apply_shifts(q, test_group, shifts[name]) for name, q in raw_test.items()}
        slices = {
            "all": np.ones(len(truth), bool),
            "running": test["running"].to_numpy(),
            "running_late_5": test["running"].to_numpy() & (test["late"].to_numpy() >= 5),
            "not_started": ~test["running"].to_numpy(),
            "long_distance": test["cat"].to_numpy() == 0,
        }
        if "no_turnarounds_50" in test.columns:
            at_risk = test["full_50"].to_numpy() - test["no_turnarounds_50"].to_numpy() >= 2
            slices["not_started_turnaround_at_risk"] = slices["not_started"] & at_risk
        table = []
        for slice_name, chosen in slices.items():
            for h in scoring.HORIZONS:
                pick = chosen & (horizon == h)
                if pick.sum() < 200:
                    continue
                for name, q in calibrated.items():
                    t, p = truth[pick], q[pick]
                    error = np.abs(t - p[:, 2])
                    row = {
                        "slice": slice_name, "horizon": h, "model": name, "events": int(pick.sum()),
                        "mae": error.mean(), "pinball": scoring.pinball(t, p).mean(),
                        "coverage80": ((t >= p[:, 0]) & (t <= p[:, 4])).mean(), "width80": (p[:, 4] - p[:, 0]).mean(),
                        "mae_uncalibrated": np.abs(t - raw_test[name][pick][:, 2]).mean(),
                        "coverage80_uncalibrated": (
                            (t >= raw_test[name][pick][:, 0]) & (t <= raw_test[name][pick][:, 4])
                        ).mean(),
                    }  # fmt: skip
                    if name != "trees":
                        reference = calibrated["trees"][pick]
                        row["pinball_vs_trees_low"], row["pinball_vs_trees_high"] = scoring.day_bootstrap(
                            scoring.pinball(t, p), scoring.pinball(t, reference), day[pick]
                        )
                    table.append(row)
        result = pl.DataFrame(table).with_columns(pl.selectors.float().round(4))
        result.write_csv(paths.RESULTS / file)
        pl.Config.set_tbl_rows(200)
        shown = result.filter(pl.col("slice").is_in(["all", "long_distance"]))
        print(file, shown.select("slice", "horizon", "model", "events", "mae", "pinball", "coverage80", "width80"))
        return calibrated

    test = rows["test"]
    measure(rows["confirm"], "confirmation.csv")
    calibrated = measure(test, "benchmark.csv")
    log("scored")
    engine = ["git", "log", "-1", "--format=%h", "--", "engine/src"]
    used = {split: [str(d) for d in days[split]] for split in days}
    meta = {
        "engine_commit": subprocess.run(engine, capture_output=True, text=True, cwd=paths.ROOT).stdout.strip(),
        "errors_fixed": FIXED,
        "snapshots": SNAPSHOTS,
        "draws": SAMPLES,
        "scored_arrivals": {k: rows[k].height for k in ("test", "confirm")},
        "days": used,
    }
    (paths.RESULTS / "benchmark_setup.json").write_text(json.dumps(meta, indent=1) + "\n")
    test.select("day", "now", "index", "truth", "ahead").with_columns(
        *(pl.Series(f"hybrid_{k}", calibrated["hybrid"][:, i]) for i, k in enumerate(("10", "25", "50", "75", "90"))),
        *(pl.Series(f"trees_{k}", calibrated["trees"][:, i]) for i, k in enumerate(("10", "25", "50", "75", "90"))),
        *(
            pl.Series(f"net_{k}", calibrated["network_full"][:, i])
            for i, k in enumerate(("10", "25", "50", "75", "90"))
        ),
    ).write_parquet(paths.CACHE / "test_predictions.parquet")
    log("done")


if __name__ == "__main__":
    {"simulate": simulate, "score": score}[sys.argv[1]](*sys.argv[2:])
