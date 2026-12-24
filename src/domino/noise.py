"""Residual tables: what the constraints of the network leave unexplained, as binned distributions.

Two regimes per table, because a late train behaves differently from one that runs to the timetable.
"""

from dataclasses import dataclass

import numpy as np

# Probability edges of the bins; keep in step with engine/src/graph.rs.
EDGES = np.array(
    [0.0, 0.005, 0.02, 0.05, 0.1, 0.17, 0.25, 0.33, 0.41, 0.5, 0.58, 0.66, 0.74, 0.81, 0.87, 0.91, 0.94, 0.96, 0.975]
    + [0.985, 0.992, 0.996, 0.998, 0.9992, 1.0]
)
BINS = len(EDGES) - 1
MIN_SAMPLES = 300


def bin_means(values: np.ndarray) -> np.ndarray:
    """Mean of every probability bin, in tenths of a minute. Sampling bins keeps the mean of the data exactly.

    Interpolating between quantiles instead would invent delay in the thin upper tail, at every stop again.
    """
    ordered = np.sort(values.astype(np.float64))
    total = np.concatenate([[0], np.cumsum(ordered)])
    at = EDGES * len(ordered)
    whole = np.minimum(at.astype(int), len(ordered) - 1)
    below = total[whole] + (at - whole) * ordered[whole]
    return np.round(np.diff(below) / np.diff(at)).astype(np.int16)


@dataclass
class NoiseTables:
    tables: list[np.ndarray]

    def add(self, on_time: np.ndarray, late: np.ndarray, fallback: int | None) -> int:
        """Returns the table number; regimes with little data copy the fallback table."""
        thin = [len(on_time) < MIN_SAMPLES, len(late) < MIN_SAMPLES]
        if fallback is not None and all(thin):
            return fallback
        spare = self.tables[fallback] if fallback is not None else np.zeros((2, BINS), np.int16)
        rows = [spare[i] if thin[i] else bin_means(v) for i, v in enumerate((on_time, late))]
        self.tables.append(np.stack(rows))
        return len(self.tables) - 1


def fit(groups: np.ndarray, pools: np.ndarray, late: np.ndarray, residual: np.ndarray, pool_of: np.ndarray):
    """groups/pools: class and pool of every residual. pool_of: pool of every class.

    Returns (table per class, stacked tables). Pools come first; a class gets its own table if it has the data.
    """
    out = NoiseTables([])
    residual = residual.astype(np.float32)

    def split(keys: np.ndarray, count: int):
        order = np.argsort(keys, kind="stable")
        edges = np.searchsorted(keys[order], np.arange(count + 1))
        for i in range(count):
            rows = order[edges[i] : edges[i + 1]]
            yield residual[rows][~late[rows]], residual[rows][late[rows]]

    everything = out.add(residual[~late], residual[late], None)
    pool_table = [out.add(a, b, everything) for a, b in split(pools, int(pool_of.max()) + 1)]
    of_class = [out.add(a, b, pool_table[pool_of[i]]) for i, (a, b) in enumerate(split(groups, len(pool_of)))]
    return np.array(of_class, np.uint16), np.stack(out.tables)
