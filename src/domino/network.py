"""Places, legs and sections: the station-level view of the track network.

place    one location on the map; stops with separate ids at the same station (main hall, S-Bahn level) are merged
leg      two consecutive stops of some train, routed along real tracks: the chain of places it runs through
section  two neighbouring places in some chain; the unit that can be blocked and that carries headways
"""

import re
from dataclasses import dataclass, field

import numpy as np
import polars as pl
from scipy.spatial import cKDTree

from domino.osm import project
from domino.routing import PASS_RADIUS, Router, locate, simplify

MERGE_RADIUS = 260.0
END_POINTS = 300
SUFFIX = re.compile(r"\s*\((S|tief|S-Bahn|U|Gl\.[^)]*)\)$|\s*\(tief\)$|\(S\)$")


def plain_name(name: str) -> str:
    return SUFFIX.sub("", name).strip()


def assign_places(stops: pl.DataFrame) -> pl.DataFrame:
    """stops: eva, name, lon, lat, weight. Adds `place`, numbered by descending weight of its busiest stop."""
    stops = stops.sort("weight", "eva", descending=[True, False])
    xy = project(stops["lon"].to_numpy(), stops["lat"].to_numpy())
    names = [plain_name(n) for n in stops["name"]]
    tree = cKDTree(xy)
    place = np.full(len(xy), -1)
    count = 0
    for i in range(len(xy)):
        if place[i] >= 0:
            continue
        place[i] = count
        for j in tree.query_ball_point(xy[i], 1500.0):
            same = names[j] == names[i]
            if place[j] < 0 and (same or np.linalg.norm(xy[i] - xy[j]) < MERGE_RADIUS):
                place[j] = count
        count += 1
    return stops.with_columns(place=pl.Series(place, dtype=pl.Int32))


@dataclass
class Network:
    chains: dict[tuple[int, int], tuple[list[int], list[float]]] = field(default_factory=dict)
    routed: dict[tuple[int, int], bool] = field(default_factory=dict)
    lines: dict[tuple[int, int], np.ndarray] = field(default_factory=dict)


def cut(line: np.ndarray, xy: np.ndarray, start: float, end: float) -> np.ndarray:
    along = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(xy, axis=0), axis=1))])
    inner = (along > start) & (along < end)
    at = np.concatenate([[start], along[inner], [end]])
    return np.stack([np.interp(at, along, line[:, 0]), np.interp(at, along, line[:, 1])], axis=1)


def build(
    router: Router, lonlat: np.ndarray, pairs: list[tuple[int, int]], tolerance=45.0, paths: dict | None = None
) -> Network:
    """pairs of place numbers, most frequent first, so each section takes its shape from its main traffic.

    `paths` holds routes found beforehand with `Router.paths_from`.
    """
    net = Network()
    for a, b in pairs:
        if (a, b) in net.chains:
            continue
        path = router.path(a, b) if paths is None else paths[a, b]
        if not path:
            chain, marks = [a, b], [0.0, 1.0]
            line = np.stack([lonlat[a], lonlat[b]])
            xy = project(line[:, 0], line[:, 1])
            at = [0.0, float(np.linalg.norm(xy[1] - xy[0]))]
        else:
            line = router.polyline(path)
            xy = project(line[:, 0], line[:, 1])
            total = float(np.linalg.norm(np.diff(xy, axis=0), axis=1).sum())
            # The route boards and leaves close to the two stations, so only its ends have to be searched.
            start = locate(xy[:END_POINTS], router.stations[a])[1]
            tail = xy[-END_POINTS:]
            end = total - float(np.linalg.norm(np.diff(tail, axis=0), axis=1).sum())
            end += locate(tail, router.stations[b])[1]
            if end - start < 1.0:
                start, end = 0.0, total
            inner = []
            for s, (gap, pos) in router.passed(a, b, path).items():
                if gap <= PASS_RADIUS and start + 150 < pos < end - 150:
                    inner.append((pos, s))
            inner.sort()
            chain = [a, *(s for _, s in inner), b]
            at = [start, *(p for p, _ in inner), end]
            marks = [(p - start) / (end - start) for p in at]
        net.chains[a, b] = (chain, marks)
        net.routed[a, b] = bool(path)
        for (u, pu), (v, pv) in zip(zip(chain, at, strict=True), zip(chain[1:], at[1:], strict=True), strict=False):
            key = (min(u, v), max(u, v))
            if key in net.lines:
                continue
            part = cut(line, xy, pu, pv)
            part = part[simplify(project(part[:, 0], part[:, 1]), tolerance)]
            net.lines[key] = part if u < v else part[::-1]
    return net
