"""Route every pair of consecutive stops along the track graph and find the stations passed on the way."""

import heapq

import numpy as np
from scipy.spatial import cKDTree

from domino.osm import RailGraph

ACCESS_RADIUS = 450.0  # a stop may use any track this close to its coordinate
ACCESS_WEIGHT = 3.0  # but nearer tracks are preferred
PASS_RADIUS = 130.0
MAX_DETOUR = 2.6


def edge_samples(graph: RailGraph, step: float = 60.0) -> tuple[np.ndarray, np.ndarray]:
    """Points along every edge, so stations can be matched to long edges without a nearby junction."""
    from domino.osm import project

    points, owners = [], []
    for number, (_, _, length, _, lonlat) in enumerate(graph.edges):
        xy = project(lonlat[:, 0], lonlat[:, 1])
        along = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(xy, axis=0), axis=1))])
        at = np.linspace(0, along[-1], max(2, int(length / step) + 1))
        points.append(np.stack([np.interp(at, along, xy[:, 0]), np.interp(at, along, xy[:, 1])], 1))
        owners.append(np.full(len(at), number))
    return np.concatenate(points), np.concatenate(owners)


class Router:
    def __init__(self, graph: RailGraph, stations: np.ndarray):
        self.graph = graph
        self.stations = stations
        vertices = cKDTree(graph.xy)
        self.access: list[dict[int, float]] = [
            {
                int(v): float(np.linalg.norm(graph.xy[v] - xy)) * ACCESS_WEIGHT
                for v in vertices.query_ball_point(xy, ACCESS_RADIUS)
            }
            for xy in stations
        ]
        points, owners = edge_samples(graph)
        tree = cKDTree(points)
        self.near_edges = [set(owners[tree.query_ball_point(xy, PASS_RADIUS)].tolist()) for xy in stations]
        self.edge_stations: dict[int, list[int]] = {}
        for station, edges in enumerate(self.near_edges):
            for edge in edges:
                self.edge_stations.setdefault(edge, []).append(station)

    def path(self, a: int, b: int) -> list[tuple[int, int]] | None:
        """Edges as (edge, direction) from station a to station b, or None if nothing sensible exists."""
        graph, goal = self.graph, self.access[b]
        if not self.access[a] or not goal:
            return None
        target = self.stations[b]
        direct = float(np.linalg.norm(self.stations[a] - target))
        limit = direct * MAX_DETOUR + 4 * ACCESS_RADIUS * ACCESS_WEIGHT
        xy = graph.xy

        def bound(v: int) -> float:
            dx, dy = xy[v, 0] - target[0], xy[v, 1] - target[1]
            return max(0.0, (dx * dx + dy * dy) ** 0.5 - ACCESS_RADIUS * 2)

        cost = dict(self.access[a])
        came: dict[int, tuple[int, int]] = {}
        heap = [(c + bound(v), v) for v, c in cost.items()]
        heapq.heapify(heap)
        best, end = float("inf"), -1
        done = set()
        while heap:
            f, v = heapq.heappop(heap)
            if f >= best or f > limit:
                break
            if v in done:
                continue
            done.add(v)
            if v in goal and cost[v] + goal[v] < best:
                best, end = cost[v] + goal[v], v
            for w, c, edge in graph.adjacent[v]:
                new = cost[v] + c
                if new < cost.get(w, float("inf")):
                    cost[w] = new
                    came[w] = (v, edge)
                    heapq.heappush(heap, (new + bound(w), w))
        if end < 0:
            return None
        out = []
        while end in came:
            previous, edge = came[end]
            out.append((edge, 1 if graph.edges[edge][0] == previous else -1))
            end = previous
        return out[::-1]

    def polyline(self, path: list[tuple[int, int]]) -> np.ndarray:
        parts = [self.graph.edges[e][4][::d] for e, d in path]
        return np.concatenate([parts[0], *(p[1:] for p in parts[1:])])

    def passed(self, a: int, b: int, path: list[tuple[int, int]]) -> list[int]:
        """Stations next to the path, in travel order, without the two ends."""
        seen: set[int] = set()
        for edge, _ in path:
            seen.update(self.edge_stations.get(edge, ()))
        return [s for s in seen if s not in (a, b)]


def locate(line: np.ndarray, point: np.ndarray) -> tuple[float, float]:
    """(distance to the polyline, position along it) in metres."""
    start, step = line[:-1], np.diff(line, axis=0)
    size = np.maximum((step**2).sum(1), 1e-9)
    t = np.clip(((point - start) * step).sum(1) / size, 0, 1)
    gap = np.linalg.norm(start + step * t[:, None] - point, axis=1)
    i = int(gap.argmin())
    along = np.concatenate([[0], np.cumsum(np.sqrt(size))])
    return float(gap[i]), float(along[i] + t[i] * np.sqrt(size[i]))


def simplify(points: np.ndarray, tolerance: float) -> np.ndarray:
    """Douglas-Peucker mask on projected metres."""
    keep = np.zeros(len(points), bool)
    keep[[0, -1]] = True
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        base = points[b] - points[a]
        length = np.linalg.norm(base)
        rel = points[a + 1 : b] - points[a]
        if length < 1e-6:
            d = np.linalg.norm(rel, axis=1)
        else:
            d = np.abs(rel[:, 0] * base[1] - rel[:, 1] * base[0]) / length
        i = int(d.argmax())
        if d[i] > tolerance:
            keep[a + 1 + i] = True
            stack += [(a, a + 1 + i), (a + 1 + i, b)]
    return keep
