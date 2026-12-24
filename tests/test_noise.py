import numpy as np
import pytest

from domino import noise


def test_class_with_data_gets_its_own_table_and_thin_class_the_pool():
    rng = np.random.default_rng(0)
    groups = np.repeat([0, 1], [5000, 40])
    residual = np.where(groups == 0, rng.normal(50, 5, 5040), rng.normal(0, 5, 5040))
    late = np.arange(5040) % 2 == 0
    of_class, tables = noise.fit(groups, np.zeros(5040, int), late, residual, np.array([0, 0]))
    assert abs(int(tables[of_class[0]][0][9]) - 50) <= 1
    assert of_class[1] == 1, "table 0 holds everything, table 1 is the pool"
    assert (np.diff(tables, axis=2) >= 0).all()


def test_bins_keep_the_mean_of_a_heavy_tail():
    values = np.random.default_rng(0).pareto(1.5, 50_000).clip(0, 300) * 10
    means = noise.bin_means(values)
    assert np.dot(means, np.diff(noise.EDGES)) == pytest.approx(values.mean(), rel=0.01)
