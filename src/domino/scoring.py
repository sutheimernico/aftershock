"""Quantile scoring and calibration shared by every model in the benchmark."""

import numpy as np

LEVELS = np.array([0.1, 0.25, 0.5, 0.75, 0.9])
HORIZONS = {15: (5, 22.5), 30: (22.5, 45), 60: (45, 90), 120: (90, 150)}


def horizon_of(minutes_ahead: np.ndarray) -> np.ndarray:
    """Benchmark horizon of each event, 0 if outside all windows."""
    out = np.zeros(len(minutes_ahead), np.int16)
    for name, (low, high) in HORIZONS.items():
        out[(minutes_ahead >= low) & (minutes_ahead < high)] = name
    return out


def pinball(truth: np.ndarray, quantiles: np.ndarray) -> np.ndarray:
    """Mean pinball loss over the levels, per row. Twice this value approximates the CRPS."""
    gap = truth[:, None] - quantiles
    return np.maximum(LEVELS * gap, (LEVELS - 1) * gap).mean(1)


def fit_shifts(truth: np.ndarray, quantiles: np.ndarray, group: np.ndarray) -> dict[int, np.ndarray]:
    """Additive correction per group and level so that each quantile covers its share on the calibration month."""
    return {
        int(g): np.array([np.quantile(truth[group == g] - quantiles[group == g, k], a) for k, a in enumerate(LEVELS)])
        for g in np.unique(group)
    }


def apply_shifts(quantiles: np.ndarray, group: np.ndarray, shifts: dict[int, np.ndarray]) -> np.ndarray:
    out = quantiles.astype(np.float32).copy()
    for g, shift in shifts.items():
        out[group == g] += shift.astype(np.float32)
    return np.sort(out, axis=1)


def day_bootstrap(loss_a: np.ndarray, loss_b: np.ndarray, day: np.ndarray, rounds: int = 2000, seed: int = 0):
    """95 % interval of mean(a) - mean(b), resampling whole days: events of one day are not independent."""
    days, index = np.unique(day, return_inverse=True)
    total = np.bincount(index, loss_a - loss_b)
    count = np.bincount(index)
    pick = np.random.default_rng(seed).integers(0, len(days), (rounds, len(days)))
    means = total[pick].sum(1) / count[pick].sum(1)
    return float(np.quantile(means, 0.025)), float(np.quantile(means, 0.975))
