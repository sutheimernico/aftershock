import polars as pl

from domino.disruptions import standstills


def day(stopped: tuple[int, int] | None):
    """A train every five minutes from 7:00; while the station stands still, nobody arrives or leaves."""
    rows = []
    for k in range(60):
        plan = 420 + 5 * k
        late = stopped[1] - plan if stopped and stopped[0] <= plan < stopped[1] else 0
        rows.append(
            {"place": 1, "pa": plan, "da": late, "ca": False, "pd": plan + 1, "dd": late, "cd": False},
        )
    return pl.DataFrame(rows)


def test_an_ordinary_day_has_no_standstill():
    assert standstills(day(None)).height == 0


def test_a_blocked_station_is_found_with_its_times():
    found = standstills(day((500, 560)))
    assert found.select("place", "until").rows() == [(1, 560)]
    assert found["from"][0] == 496
    assert found["held"][0] == found["planned"][0] >= 24
