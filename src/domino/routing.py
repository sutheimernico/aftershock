"""Route every pair of consecutive stops along the track graph and find the stations passed on the way."""

import heapq

import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree

from domino.osm import RailGraph, project

ACCESS_RADIUS = 450.0  # a stop may use any track this close to its coordinate
ACCESS_WEIGHT = 3.0  # but nearer tracks are preferred
PASS_RADIUS = 130.0
MAX_DETOUR = 2.6


def edge_samples(graph: RailGraph, step: float = 60.0) -> tuple[np.ndarray, np.ndarray]:
    """Points along every edge, so stations can be matched to long edges without a nearby junction."""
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
        self.spots: dict[tuple[int, int], tuple[float, float]] = {}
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

    def prepare_bulk(self) -> None:
        """Graph as one sparse matrix, plus a source vertex per station that leads to the tracks near it."""
        self.link: dict[tuple[int, int], tuple[float, int]] = {}
        for u, neighbours in enumerate(self.graph.adjacent):
            for v, cost, edge in neighbours:
                # A sparse matrix would add up parallel tracks; keep the cheaper one.
                if u != v and cost < self.link.get((u, v), (float("inf"), 0))[0]:
                    self.link[u, v] = (cost, edge)
        n = len(self.graph.xy)
        rows = [u for u, _ in self.link] + [n + s for s, near in enumerate(self.access) for _ in near]
        cols = [v for _, v in self.link] + [v for near in self.access for v in near]
        # A zero would mean "no edge" to scipy.
        costs = [max(c, 1e-6) for c, _ in self.link.values()] + [
            max(c, 1e-6) for near in self.access for c in near.values()
        ]
        size = n + len(self.access)
        self.matrix = csr_matrix((costs, (rows, cols)), shape=(size, size))

    def paths_from(self, a: int, targets: list[int]) -> dict[int, list[tuple[int, int]] | None]:
        """Same answers as `path` for many targets, with one search in compiled code."""
        limits = {
            b: float(np.linalg.norm(self.stations[a] - self.stations[b])) * MAX_DETOUR
            + 4 * ACCESS_RADIUS * ACCESS_WEIGHT
            for b in targets
        }
        if not self.access[a]:
            return dict.fromkeys(targets)
        n = len(self.graph.xy)
        cost, before = dijkstra(self.matrix, indices=n + a, limit=max(limits.values()), return_predecessors=True)
        out: dict[int, list[tuple[int, int]] | None] = {}
        for b in targets:
            ends = [(cost[v] + c, v) for v, c in self.access[b].items()]
            total, v = min(ends, default=(float("inf"), -1))
            if total > limits[b]:
                out[b] = None
                continue
            path = []
            while before[v] < n:
                u = int(before[v])
                edge = self.link[u, v][1]
                path.append((edge, 1 if self.graph.edges[edge][0] == u else -1))
                v = u
            out[b] = path[::-1]
        return out

    def polyline(self, path: list[tuple[int, int]]) -> np.ndarray:
        parts = [self.graph.edges[e][4][::d] for e, d in path]
        return np.concatenate([parts[0], *(p[1:] for p in parts[1:])])

    def spot(self, edge: int, station: int) -> tuple[float, float]:
        """(distance, position along the edge) of a station next to it. Kept, because many legs share an edge."""
        if (edge, station) not in self.spots:
            lonlat = self.graph.edges[edge][4]
            self.spots[edge, station] = locate(project(lonlat[:, 0], lonlat[:, 1]), self.stations[station])
        return self.spots[edge, station]

    def passed(self, a: int, b: int, path: list[tuple[int, int]]) -> dict[int, tuple[float, float]]:
        """Stations next to the path without its two ends: (distance, position along the path)."""
        found: dict[int, tuple[float, float]] = {}
        begin = 0.0
        for edge, direction in path:
            length = self.graph.edges[edge][2]
            for station in self.edge_stations.get(edge, ()):
                if station in (a, b):
                    continue
                gap, at = self.spot(edge, station)
                if gap < found.get(station, (float("inf"), 0.0))[0]:
                    found[station] = gap, begin + (at if direction > 0 else length - at)
            begin += length
        return found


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
