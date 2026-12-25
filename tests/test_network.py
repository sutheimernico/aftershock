import numpy as np
import polars as pl
import pytest

from domino import network, osm
from domino.routing import Router, locate, simplify


def straight_line(n=200, lon0=9.0, lon1=9.4, lat=52.0, first=0, bend=0.0):
    refs = np.arange(first, first + n)
    lon = np.linspace(lon0, lon1, n)
    lats = lat + bend * np.sin(np.linspace(0, np.pi, n))
    return refs, np.stack([lon, lats], 1)


@pytest.fixture
def world():
    main, points = straight_line()
    # A second line leaves at node 0 and rejoins at node 199 far to the north.
    loop, loop_points = straight_line(first=1000, bend=0.06)
    loop[0], loop[-1] = main[0], main[-1]
    graph = osm.RailGraph([(main, points, 1.0), (loop, loop_points, 1.0)])
    lonlat = np.array([[9.0, 52.0], [9.2, 52.0], [9.4, 52.0], [9.2, 52.06], [12.0, 50.0]])
    return Router(graph, osm.project(lonlat[:, 0], lonlat[:, 1])), lonlat


def test_projection_is_true_to_length_in_central_germany():
    a, b = osm.project(np.array([9.0, 10.0]), np.array([51.0, 51.0]))
    assert np.linalg.norm(a - b) == pytest.approx(69_977, rel=0.01)


def test_leg_finds_the_station_it_passes_but_not_the_one_on_the_other_line(world):
    router, lonlat = world
    net = network.build(router, lonlat, [(0, 2)])
    chain, marks = net.chains[0, 2]
    assert chain == [0, 1, 2]
    assert marks == pytest.approx([0, 0.5, 1], abs=0.01)
    assert set(net.lines) == {(0, 1), (1, 2)}


def test_opposite_direction_reuses_the_same_section(world):
    router, lonlat = world
    net = network.build(router, lonlat, [(0, 2), (2, 0)])
    assert net.chains[2, 0][0] == [2, 1, 0]
    assert len(net.lines) == 2


def test_unreachable_station_falls_back_to_a_marked_straight_line(world):
    router, lonlat = world
    net = network.build(router, lonlat, [(0, 4)])
    assert net.routed[0, 4] is False
    assert net.chains[0, 4][0] == [0, 4]


def test_places_merge_levels_of_one_station_but_not_neighbours():
    stops = pl.DataFrame(
        {
            "eva": [1, 2, 3],
            "name": ["Berlin Ostkreuz", "Berlin Ostkreuz (S)", "Berlin Treptower Park"],
            "lon": [13.469, 13.4695, 13.4617], "lat": [52.503, 52.5032, 52.4938], "weight": [10, 30, 5],
        }
    )  # fmt: skip
    out = dict(network.assign_places(stops).select("eva", "place").iter_rows())
    assert out[1] == out[2] != out[3]


def test_locate_and_simplify():
    line = np.array([[0, 0], [50, 0.1], [100, 0], [100, 100]], float)
    assert locate(line, np.array([100, 40.0]))[0] == pytest.approx(0)
    assert locate(line, np.array([100, 40.0]))[1] == pytest.approx(140, abs=0.1)
    assert simplify(line, 1.0).tolist() == [True, False, True, True]


def test_bulk_routing_agrees_with_the_single_search(world):
    router, _ = world
    router.prepare_bulk()
    places = range(5)
    for a in places:
        others = [b for b in places if b != a]
        for b, path in router.paths_from(a, others).items():
            assert path == router.path(a, b), (a, b)
