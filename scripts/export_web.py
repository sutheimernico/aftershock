"""Packs for the browser -> web/public/data/. Usage: export_web.py YYYY-MM-DD=label ..."""

import csv
import datetime as dt
import gzip
import json
import sys

import numpy as np
import polars as pl

from domino import osm, pack, paths
from fit import PACKS

OUT = paths.ROOT / "web/public/data"


def write_gz(name: str, data: bytes) -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    packed = gzip.compress(data, 9, mtime=0)
    (OUT / f"{name}.gz").write_bytes(packed)
    return len(packed)


def map_pack() -> bytes:
    """Section shapes in map metres (y up, origin in the middle of Germany) and places."""
    places = pl.read_parquet(paths.DATA / "places.parquet")
    sections = pl.read_parquet(paths.DATA / "sections.parquet")
    origin = osm.project(np.array([10.3]), np.array([51.2]))[0]
    lengths = sections["lon"].list.len().to_numpy()
    xy = osm.project(sections["lon"].explode().to_numpy(), sections["lat"].explode().to_numpy()) - origin
    place_xy = osm.project(places["lon"].to_numpy(), places["lat"].to_numpy()) - origin
    return pack.dumps(
        {
            "section_u": sections["u"].to_numpy().astype(np.uint16),
            "section_v": sections["v"].to_numpy().astype(np.uint16),
            "shape_first": np.append(0, np.cumsum(lengths)).astype(np.int32),
            "shape_x": np.round(xy[:, 0]).astype(np.int32),
            "shape_y": np.round(xy[:, 1]).astype(np.int32),
            "place_x": np.round(place_xy[:, 0]).astype(np.int32),
            "place_y": np.round(place_xy[:, 1]).astype(np.int32),
            "place_weight": places["weight"].to_numpy().astype(np.float32),
        }
    )


def day_packs(day: str) -> tuple[bytes, dict]:
    """The engine's day pack plus run names; the names go in the same file, the engine ignores them."""
    arrays = pack.load(PACKS / "test" / f"{day}.bin")
    stops = pl.read_parquet(PACKS / "test" / f"{day}.parquet")
    runs = stops.filter(pl.col("i") == 0)
    types, lines = (sorted(runs[c].drop_nulls().unique()) for c in ("type", "line"))
    line_of = {name: i for i, name in enumerate(lines)}
    type_of = {name: i for i, name in enumerate(types)}
    arrays |= {
        "run_number": runs["number"].fill_null(0).to_numpy().astype(np.int32),
        "run_type": np.array([type_of[t] for t in runs["type"]], np.uint8),
        "run_line": np.array([line_of.get(x, 65535) for x in runs["line"]], np.uint16),
    }
    return pack.dumps(arrays), {"types": types, "lines": lines, "runs": runs.height}


def benchmarks() -> list[dict]:
    """The three scores, see README: the fresh days count, the other two show how the error was found."""
    out = []
    for key, table, setup, days in (
        ("fresh", "confirmation.csv", "benchmark_setup.json", "confirm"),
        ("first", "first_score/benchmark.csv", "first_score/benchmark_setup.json", "test"),
        ("fixed", "benchmark.csv", "benchmark_setup.json", "test"),
    ):
        # Before the second run benchmark.csv still is the first score.
        meta = json.loads((paths.RESULTS / setup).read_text())["days"]
        if days not in meta or not (paths.RESULTS / table).exists() or (key == "fixed" and "confirm" not in meta):
            continue
        with (paths.RESULTS / table).open() as f:
            rows = [r for r in csv.DictReader(f) if r["slice"] in ("all", "running_late_5", "long_distance")]
        keep = ("slice", "horizon", "model", "mae", "pinball", "coverage80")
        out.append({"id": key, "days": len(meta[days]), "rows": [{k: r[k] for k in keep} for r in rows]})
    return out


def main() -> None:
    chosen = [a.split("=", 1) for a in sys.argv[1:]]
    places = pl.read_parquet(paths.DATA / "places.parquet")
    print("net", write_gz("net.bin", (PACKS / "net.bin").read_bytes()))
    print("map", write_gz("map.bin", map_pack()))
    index = {"places": places["name"].to_list(), "days": []}
    for day, label in chosen:
        data, names = day_packs(day)
        print(day, write_gz(f"{day}.bin", data))
        index["days"].append({"day": day, "label": label, "weekday": dt.date.fromisoformat(day).weekday(), **names})
    index["benchmarks"] = benchmarks()
    cases = paths.RESULTS / "cases.json"
    if cases.exists():
        index["cases"] = json.loads(cases.read_text())
    fit = json.loads((paths.RESULTS / "fit.json").read_text())
    index["fit"] = {k: v for k, v in fit.items() if k != "train_days"} | {"train_days": len(fit["train_days"])}
    print("index", write_gz("index.json", json.dumps(index, ensure_ascii=False).encode()))


if __name__ == "__main__":
    main()
