"""Residual tables: what the constraints of the network leave unexplained, as quantiles.

Two regimes per table, because a late train behaves differently from one that runs to the timetable.
"""

from dataclasses import dataclass

import numpy as np

LEVELS = np.linspace(0, 1, 21)
MIN_SAMPLES = 300


def quantiles(values: np.ndarray) -> np.ndarray:
    """21 quantiles in tenths of a minute. The two ends are the 0.1 % and 99.9 % points, not the extremes."""
    levels = LEVELS.copy()
    levels[0], levels[-1] = 0.001, 0.999
    # Reports are whole minutes; spreading them over the minute gives a continuous distribution.
    jitter = (np.arange(len(values)) * 0.6180339887 % 1 - 0.5) * 10
    return np.round(np.quantile(values + jitter, levels)).astype(np.int16)


@dataclass
class NoiseTables:
    tables: list[np.ndarray]

    def add(self, on_time: np.ndarray, late: np.ndarray, fallback: int | None) -> int:
        """Returns the table number; regimes with little data copy the fallback table."""
        thin = [len(on_time) < MIN_SAMPLES, len(late) < MIN_SAMPLES]
        if fallback is not None and all(thin):
            return fallback
        spare = self.tables[fallback] if fallback is not None else np.zeros((2, len(LEVELS)), np.int16)
        rows = [spare[i] if thin[i] else quantiles(v) for i, v in enumerate((on_time, late))]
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
