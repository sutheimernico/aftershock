"""Stops + OSM tracks -> data/places.parquet, .cache/model/legs.parquet, data/sections.parquet."""

import argparse
import pickle
import time
from pathlib import Path

import numpy as np
import polars as pl

from domino import network, osm, paths
from domino.routing import Router


def used_stops() -> tuple[pl.DataFrame, pl.DataFrame]:
    """Every stop id with its traffic, and every pair of consecutive stops, from all ingested days."""
    stops, pairs = [], []
    for path in sorted(paths.DAYS.glob("*.parquet")):
        day = pl.read_parquet(path, columns=["trip", "start", "seq", "eva", "name"]).with_columns(
            pl.col("name").cast(pl.String)
        )
        stops.append(day.group_by("eva").agg(pl.col("name").first(), n=pl.len()))
        pairs.append(
            day.sort("trip", "start", "seq")
            .with_columns(to=pl.col("eva").shift(-1).over("trip", "start"))
            .filter(pl.col("to").is_not_null() & (pl.col("to") != pl.col("eva")))
            .group_by("eva", "to")
            .agg(n=pl.len())
        )
    return (
        pl.concat(stops).group_by("eva").agg(pl.col("name").first(), weight=pl.col("n").sum()),
        pl.concat(pairs).group_by("eva", "to").agg(pl.col("n").sum()),
    )


def coordinates(stops: pl.DataFrame) -> pl.DataFrame:
    table = pl.read_csv(paths.GEO / "trainline-stations.csv", separator=";", infer_schema_length=0).filter(
        pl.col("latitude").is_not_null() & pl.col("longitude").is_not_null()
    )
    table = table.with_columns(pl.col("latitude", "longitude").cast(pl.Float64))
    by_id = (
        table.with_columns(eva=pl.col("db_id").cast(pl.Int32, strict=False))
        .filter(pl.col("eva").is_not_null())
        .unique("eva", keep="first", maintain_order=True)
        .select("eva", lon="longitude", lat="latitude")
    )
    out = stops.join(by_id, on="eva", how="left")
    plain = pl.col("name").map_elements(network.plain_name, return_dtype=pl.String)
    known = (
        out.filter(pl.col("lon").is_not_null())
        .with_columns(plain=plain)
        .sort("weight", descending=True)
        .unique("plain", keep="first", maintain_order=True)
        .select("plain", lon2="lon", lat2="lat")
    )
    foreign = table.select(plain="name", lon3="longitude", lat3="latitude").unique(
        "plain", keep="first", maintain_order=True
    )
    return (
        out.with_columns(plain=plain)
        .join(known, on="plain", how="left")
        .join(foreign, on="plain", how="left")
        .select(
            "eva", "name", "weight",
            lon=pl.coalesce("lon", "lon2", "lon3"), lat=pl.coalesce("lat", "lat2", "lat3"),
        )
    )  # fmt: skip


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pbf", type=Path, default=paths.GEO / "germany-latest.osm.pbf")
    parser.add_argument("--fresh", action="store_true", help="read the tracks again instead of the saved graph")
    args = parser.parse_args()
    began = time.time()

    def log(*text: object) -> None:
        print(f"{time.time() - began:6.0f}s", *text, flush=True)

    stops, pairs = used_stops()
    stops = coordinates(stops)
    missing = stops.filter(pl.col("lon").is_null())
    log(
        stops.height,
        "stops,",
        missing.height,
        "without coordinates:",
        missing["name"].to_list()[:12],
    )
    stops = network.assign_places(stops.filter(pl.col("lon").is_not_null()))
    places = (
        stops.sort("weight", descending=True)
        .group_by("place", maintain_order=True)
        .agg(pl.col("name").first(), pl.col("lon", "lat").first(), pl.col("weight").sum(), evas="eva")
        .sort("place")
        .with_columns(name=pl.col("name").map_elements(network.plain_name, return_dtype=pl.String))
    )
    log(places.height, "places")

    lonlat = places.select("lon", "lat").to_numpy()
    saved = paths.GEO / f"router-{args.pbf.stem}.pkl"
    router = pickle.loads(saved.read_bytes()) if saved.exists() and not args.fresh else None
    if router is not None:
        router.spots = {}
    if router is None or not np.array_equal(router.stations, osm.project(lonlat[:, 0], lonlat[:, 1])):
        ways = osm.read_ways(args.pbf)
        log(len(ways), "rail ways")
        graph = osm.RailGraph(ways)
        log(len(graph.xy), "junctions,", len(graph.edges), "edges")
        router = Router(graph, osm.project(lonlat[:, 0], lonlat[:, 1]))
        router.prepare_bulk()
        saved.write_bytes(pickle.dumps(router))
    log("stations snapped")

    lookup = dict(stops.select("eva", "place").iter_rows())
    ranked: dict[tuple[int, int], int] = {}
    for a, b, n in pairs.iter_rows():
        if a in lookup and b in lookup and lookup[a] != lookup[b]:
            key = lookup[a], lookup[b]
            ranked[key] = ranked.get(key, 0) + n
    order = sorted(ranked, key=lambda k: -ranked[k])
    targets: dict[int, list[int]] = {}
    for a, b in order:
        targets.setdefault(a, []).append(b)
    routes = {}
    for k, (a, ends) in enumerate(targets.items()):
        routes |= {(a, b): path for b, path in router.paths_from(a, ends).items()}
        if k % 1000 == 999:
            log("routed from", k + 1, "of", len(targets), "stations")
    log("all routes found")
    net = network.build(router, lonlat, order, paths=routes)
    traffic = sum(ranked.values())
    share = sum(ranked[k] for k in order if net.routed[k]) / traffic
    log(
        len(order),
        "legs routed on tracks for",
        f"{share:.2%} of leg traffic;",
        len(net.lines),
        "sections",
    )

    paths.DATA.mkdir(exist_ok=True)
    paths.MODEL.mkdir(exist_ok=True, parents=True)
    places.write_parquet(paths.DATA / "places.parquet")
    pl.DataFrame(
        {
            "a": [k[0] for k in order], "b": [k[1] for k in order], "n": [ranked[k] for k in order],
            "routed": [net.routed[k] for k in order],
            "chain": [net.chains[k][0] for k in order], "marks": [net.chains[k][1] for k in order],
        },
        schema_overrides={"a": pl.Int32, "b": pl.Int32, "chain": pl.List(pl.Int32)},
    ).write_parquet(paths.MODEL / "legs.parquet")  # fmt: skip
    pl.DataFrame(
        {
            "u": [k[0] for k in net.lines], "v": [k[1] for k in net.lines],
            "lon": [np.round(line[:, 0], 5).tolist() for line in net.lines.values()],
            "lat": [np.round(line[:, 1], 5).tolist() for line in net.lines.values()],
        },
        schema_overrides={"u": pl.Int32, "v": pl.Int32},
    ).write_parquet(paths.DATA / "sections.parquet")  # fmt: skip
    log("written")


if __name__ == "__main__":
    main()
