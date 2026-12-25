"""Real standstills of the test period: does the model get the wave right if it only knows place and duration?

A case starts CUT minutes after the last movement at the station. The forecast sees the day up to that moment. It then
runs twice: as it is, and told that the station stays shut until the time movement really resumed (known only in
hindsight). For trains due at the station itself that is close to being told the answer; the test is `spread`, the
trains that never call there. The cases favour the model in one way: standstills in which most trains were cancelled are
left out, because the model cannot cancel. -> results/cases.json
"""

import json
import subprocess

import numpy as np
import polars as pl

from domino import disruptions, pack, paths
from fit import ENGINE, PACKS, usable

CUT, HORIZON, SAMPLES, CASES = 10, 240, 100, 12
OUT = paths.CACHE / "cases"


def forecast(case: dict, name: str, options: str) -> pl.DataFrame:
    target = OUT / name
    target.mkdir(parents=True, exist_ok=True)
    now = case["from"] + CUT
    file = PACKS / "test" / f"{case['day']}.bin"
    subprocess.run(
        [ENGINE, "forecast", PACKS / "net.bin", target, str(now), str(HORIZON), str(SAMPLES), options, file], check=True
    )
    r = pack.load(target / f"{case['day']}.bin")
    return (
        pl.DataFrame(
            {"index": r["stop"].astype(np.uint32), "arrival": r["arrival"]}
            | {f"{name}_{q}": r[f"q{q}"] / 10 for q in ("10", "50", "90")}
        )
        .filter(pl.col("arrival") == 1)
        .drop("arrival")
    )


def evaluate(case: dict) -> dict:
    stops = pl.read_parquet(PACKS / "test" / f"{case['day']}.parquet")
    now, place = case["from"] + CUT, case["place"]
    shut = f"@place:{place}:{case['from']}:{case['until']}"
    rows = (
        forecast(case, "told", "th" + shut)
        .join(forecast(case, "told_alone", "-" + shut), on="index")
        .join(forecast(case, "blind", "th"), on="index")
        .join(stops, on="index")
        .filter(~pl.col("ca") & ~pl.col("extra") & pl.col("da").is_not_null())
    )
    past = pl.concat(
        [
            stops.filter(~pl.col(c)).select("run", at=pl.col(p) + pl.col(d), late=d)
            for p, d, c in (("pa", "da", "ca"), ("pd", "dd", "cd"))
        ]
    ).filter(pl.col("at") <= now)
    last = past.sort("run", "at").group_by("run", maintain_order=True).last().select("run", known="late")
    rows = rows.join(last, on="run", how="left").with_columns(pl.col("known").fill_null(0))
    # Chosen by the timetable, before looking at any outcome: trains due at the station while it was shut.
    due = pl.coalesce("pa", "pd")
    through = stops.filter((pl.col("place") == place) & due.is_between(case["from"], case["until"]))["run"].unique()
    direct = rows.filter(pl.col("run").is_in(through.implode()))
    # Chosen by the model: trains that never call at the station, expected to be hit at least three minutes harder.
    calls = stops.filter(pl.col("place") == place)["run"].unique()
    spread = rows.filter(~pl.col("run").is_in(calls.implode()) & (pl.col("told_50") - pl.col("blind_50") >= 3))

    def errors(table: pl.DataFrame) -> dict:
        if table.is_empty():
            return {"arrivals": 0}
        truth = pl.col("da")
        inside = (truth >= pl.col("told_10")) & (truth <= pl.col("told_90"))
        return {
            "arrivals": table.height,
            "trains": table["run"].n_unique(),
            "mean_delay": round(table["da"].mean(), 1),
            "mean_predicted": round(table["told_50"].mean(), 1),
            "coverage80": round(table.select(inside.mean()).item(), 3),
        } | {
            f"mae_{name}": round(table.select((truth - pl.col(column)).abs().mean()).item(), 2)
            for name, column in (
                ("told", "told_50"), ("told_without_links", "told_alone_50"), ("blind", "blind_50"), ("stays", "known"),
            )
        }  # fmt: skip

    return case | {"day": str(case["day"]), "now": now, "direct": errors(direct), "spread": errors(spread)}


def main() -> None:
    names = pl.read_parquet(paths.DATA / "places.parquet").select("place", "name")
    found = []
    for day in usable("test"):
        stops = pl.read_parquet(PACKS / "test" / f"{day}.parquet")
        found.append(disruptions.standstills(stops).with_columns(day=pl.lit(day)))
    cases = pl.concat(found).join(names, on="place").sort("held", "place", descending=[True, False])
    print(cases.height, "standstills on", cases["day"].n_unique(), "test days")
    # One case per day: neighbouring stations of one incident stand still together.
    chosen = cases.unique("day", keep="first", maintain_order=True).head(CASES)
    results = [evaluate(c) for c in chosen.iter_rows(named=True)]

    def pooled(part: str) -> dict:
        parts = [r[part] for r in results if r[part]["arrivals"]]
        n = sum(p["arrivals"] for p in parts)
        keys = [k for k in parts[0] if k.startswith("mae_") or k == "coverage80"]
        return {"cases": len(parts), "arrivals": n} | {
            k: round(sum(p[k] * p["arrivals"] for p in parts) / n, 3) for k in keys
        }

    summary = {
        "standstills_found": cases.height,
        "rule": "no movement for 25 to 240 minutes, at least 8 events due, 70 % of them held; largest per day",
        "direct": pooled("direct"),
        "spread": pooled("spread"),
        "cases": results,
    }
    (paths.RESULTS / "cases.json").write_text(json.dumps(summary, indent=1, ensure_ascii=False) + "\n")
    print(json.dumps({k: v for k, v in summary.items() if k != "cases"}, indent=1))
    for r in results:
        print(r["day"], r["name"], r["from"], r["until"], r["direct"], r["spread"])


if __name__ == "__main__":
    main()
