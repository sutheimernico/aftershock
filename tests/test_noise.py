import numpy as np

from domino import noise


def test_class_with_data_gets_its_own_table_and_thin_class_the_pool():
    rng = np.random.default_rng(0)
    groups = np.repeat([0, 1], [5000, 40])
    residual = np.where(groups == 0, rng.normal(50, 5, 5040), rng.normal(0, 5, 5040))
    late = np.arange(5040) % 2 == 0
    of_class, tables = noise.fit(groups, np.zeros(5040, int), late, residual, np.array([0, 0]))
    assert abs(int(tables[of_class[0]][0][10]) - 50) <= 1
    assert of_class[1] == 1, "table 0 holds everything, table 1 is the pool"
    assert (np.diff(tables, axis=2) >= 0).all()


def test_whole_minutes_become_a_continuous_distribution():
    q = noise.quantiles(np.zeros(1000))
    assert q[0] < -4 and q[-1] > 4 and abs(q[10]) <= 1
