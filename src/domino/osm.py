"""Rail tracks from an OpenStreetMap extract -> a contracted routing graph.

Nodes that are neither ends nor junctions are folded into edge geometry, so routing works on junctions only.
Coordinates are Web-Mercator-like metres scaled to true length at 51 degrees north; good to about 5 % in Germany.
"""

from pathlib import Path

import numpy as np

KINDS = {"rail": 1.0, "light_rail": 1.1, "narrow_gauge": 1.3, "tram": 2.5, "subway": 4.0}
SERVICE_PENALTY = {"crossover": 1.5, "siding": 1.6, "yard": 4.0, "spur": 6.0}
REF_LAT = np.radians(51.0)
EARTH = 6_371_000.0
MAX_EDGE = 300.0


def project(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    lat = np.radians(np.asarray(lat, float))
    x = np.radians(np.asarray(lon, float)) * EARTH * np.cos(REF_LAT)
    y = np.log(np.tan(np.pi / 4 + lat / 2)) * EARTH * np.cos(REF_LAT)
    return np.stack([x, y], axis=-1)


def read_ways(pbf: Path) -> list[tuple[np.ndarray, np.ndarray, float]]:
    """(node ids, lon/lat, cost factor) for every rail way in the extract.

    Two passes: collect the ways, then only the nodes they use. A location index over all nodes of Germany would need
    several gigabytes.
    """
    import osmium

    ways: list[tuple[np.ndarray, float]] = []
    for way in osmium.FileProcessor(str(pbf), osmium.osm.WAY).with_filter(osmium.filter.KeyFilter("railway")):
        kind = way.tags.get("railway")
        if kind not in KINDS or len(way.nodes) < 2:
            continue
        factor = KINDS[kind] * SERVICE_PENALTY.get(way.tags.get("service"), 1.0)
        if way.tags.get("usage") in ("industrial", "military", "test", "tourism"):
            factor *= 3
        ways.append((np.array([n.ref for n in way.nodes], np.int64), factor))

    wanted = np.unique(np.concatenate([refs for refs, _ in ways]))
    lonlat = np.full((len(wanted), 2), np.nan)
    for node in osmium.FileProcessor(str(pbf), osmium.osm.NODE).with_filter(osmium.filter.IdFilter(wanted.tolist())):
        lonlat[np.searchsorted(wanted, node.id)] = node.lon, node.lat

    out = []
    for refs, factor in ways:
        points = lonlat[np.searchsorted(wanted, refs)]
        inside = ~np.isnan(points[:, 0])
        if inside.sum() >= 2:
            out.append((refs[inside], points[inside], factor))
    return out


class RailGraph:
    """Junction graph with polylines on the edges."""

    def __init__(self, ways: list[tuple[np.ndarray, np.ndarray, float]]):
        refs = np.concatenate([w[0] for w in ways])
        ids, inverse, counts = np.unique(refs, return_inverse=True, return_counts=True)
        lonlat = np.empty((len(ids), 2))
        lonlat[inverse] = np.concatenate([w[1] for w in ways])
        xy = project(lonlat[:, 0], lonlat[:, 1])
        keep = counts > 1
        offset = 0
        spans = []
        for way_refs, _, factor in ways:
            index = inverse[offset : offset + len(way_refs)]
            keep[index[0]] = keep[index[-1]] = True
            # Long plain track gets extra vertices, otherwise a station half way has no vertex to board at.
            along = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(xy[index], axis=0), axis=1))])
            keep[index[np.flatnonzero(np.diff(along // MAX_EDGE)) + 1]] = True
            spans.append((index, factor))
            offset += len(way_refs)

        self.vertex_of = np.full(len(ids), -1, np.int64)
        self.vertex_of[keep] = np.arange(keep.sum())
        self.xy = xy[keep]
        self.lonlat = lonlat[keep]
        self.edges: list[tuple[int, int, float, float, np.ndarray]] = []
        self.adjacent: list[list[tuple[int, float, int]]] = [[] for _ in range(len(self.xy))]
        for index, factor in spans:
            cuts = np.flatnonzero(keep[index])
            for a, b in zip(cuts[:-1], cuts[1:], strict=True):
                part = index[a : b + 1]
                length = float(np.linalg.norm(np.diff(xy[part], axis=0), axis=1).sum())
                u, v = int(self.vertex_of[part[0]]), int(self.vertex_of[part[-1]])
                edge = len(self.edges)
                self.edges.append((u, v, length, factor, lonlat[part]))
                self.adjacent[u].append((v, length * factor, edge))
                self.adjacent[v].append((u, length * factor, edge))
