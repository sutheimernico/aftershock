import numpy as np
import pytest

from domino import scoring


def test_horizons_are_disjoint_windows():
    assert scoring.horizon_of(np.array([1, 5, 22, 22.5, 60, 100, 149, 200])).tolist() == [
        0,
        15,
        15,
        30,
        60,
        120,
        120,
        0,
    ]


def test_pinball_of_a_perfect_forecast_is_zero_and_misses_cost():
    truth = np.array([3.0, 10.0])
    assert scoring.pinball(truth, np.repeat(truth[:, None], 5, 1)).tolist() == [0, 0]
    assert scoring.pinball(np.array([10.0]), np.zeros((1, 5)))[0] == pytest.approx(10 * scoring.LEVELS.mean())


def test_shifts_restore_coverage_and_order():
    rng = np.random.default_rng(0)
    truth = rng.normal(0, 4, 20_000)
    group = np.arange(20_000) % 2
    narrow = np.repeat(np.zeros((20_000, 1)), 5, 1)
    fixed = scoring.apply_shifts(narrow, group, scoring.fit_shifts(truth[:10_000], narrow[:10_000], group[:10_000]))
    inside = (truth[10_000:] >= fixed[10_000:, 0]) & (truth[10_000:] <= fixed[10_000:, 4])
    assert inside.mean() == pytest.approx(0.8, abs=0.02)
    assert (np.diff(fixed, axis=1) >= 0).all()


def test_bootstrap_interval_covers_a_known_difference():
    day = np.repeat(np.arange(30), 100)
    a, b = np.full(3000, 2.0), np.full(3000, 1.5)
    assert scoring.day_bootstrap(a, b, day) == pytest.approx((0.5, 0.5))
