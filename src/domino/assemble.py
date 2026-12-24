"""Turns fitted tables and cleaned days into the packs the engine reads."""

import numpy as np
import polars as pl

from domino import links

NONE16 = -32768
NO_LEG = 65535
ORIGIN_CLASSES = 3  # one per category for the first departure of a run


class Encoder:
    """Maps places, legs and categories to the table numbers used in the packs."""

    def __init__(self, places: pl.DataFrame, legs: pl.DataFrame, sections: pl.DataFrame):
        self.places = places
        self.legs = legs.with_row_index("leg")
        self.sections = sections
        self.section_number = {(u, v): i for i, (u, v) in enumerate(sections.select("u", "v").iter_rows())}
        self.count_places, self.count_legs = places.height, legs.height
        self.leg_of = self.legs.select("leg", place="a", to="b").with_columns(pl.col("leg").cast(pl.Int32))
        if self.count_legs >= NO_LEG:
            raise ValueError(f"{self.count_legs} legs do not fit into 16 bits")
        self.classes = pl.DataFrame(schema={"leg": pl.Int32, "cat": pl.Int8, "run_class": pl.Int32})

    def directed(self, u: int, v: int) -> int:
        return self.section_number[min(u, v), max(u, v)] * 2 + (u > v)

    def first_sections(self) -> pl.DataFrame:
        rows = [(a, b, self.directed(c[0], c[1])) for a, b, c in self.legs.select("a", "b", "chain").iter_rows()]
        return pl.DataFrame(rows, schema={"place": pl.Int32, "to": pl.Int32, "section": pl.Int32}, orient="row")

    def set_run_classes(self, seen: pl.DataFrame) -> pl.DataFrame:
        """seen: place, to, cat, ... per class met in training. Classes 0 to 2 are for legs never met, by category."""
        numbered = seen.join(self.leg_of, on=["place", "to"], how="inner").sort("leg", "cat")
        numbered = numbered.with_row_index("run_class", offset=3).with_columns(pl.col("run_class").cast(pl.Int32))
        self.classes = numbered.select("leg", pl.col("cat").cast(pl.Int8), "run_class")
        if self.run_classes > 65535:
            raise ValueError(f"{self.run_classes} run classes do not fit into 16 bits")
        return numbered

    def dwell_class(self) -> pl.Expr:
        cat = pl.col("cat").cast(pl.Int32)
        return pl.when("first").then(cat).otherwise(ORIGIN_CLASSES + pl.col("place") * 3 + cat)

    @property
    def run_classes(self) -> int:
        return self.classes.height + 3

    @property
    def dwell_classes(self) -> int:
        return ORIGIN_CLASSES + self.count_places * 3

    def net_arrays(self, fitted: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
        chains = self.legs["chain"].to_list()
        flat = [
            self.directed(u, v) if v is not None else -1
            for chain in chains
            for u, v in zip(chain, [*chain[1:], None], strict=True)
        ]
        return {
            "leg_first": np.cumsum([0, *map(len, chains)]).astype(np.int32),
            "leg_place": np.concatenate(chains).astype(np.uint16),
            "leg_mark": np.concatenate(self.legs["marks"].to_list()).astype(np.float32),
            "leg_section": np.array(flat, np.int32),
            "place_lon": self.places["lon"].to_numpy().astype(np.float32),
            "place_lat": self.places["lat"].to_numpy().astype(np.float32),
            **fitted,
        }

    def add_classes(self, stops: pl.DataFrame) -> pl.DataFrame:
        """stops with `to` -> adds leg, run_class and dwell_class."""
        return (
            stops.join(self.leg_of, on=["place", "to"], how="left", maintain_order="left")
            .join(self.classes, on=["leg", "cat"], how="left", maintain_order="left")
            .with_columns(pl.col("run_class").fill_null(pl.col("cat").cast(pl.Int32)), dwell_class=self.dwell_class())
        )  # fmt: skip


def day_arrays(stops: pl.DataFrame, day_links: pl.DataFrame) -> dict[str, np.ndarray]:
    """stops: cleaned, with classes, ordered by run. day_links: from_stop, to_stop, min, patience, belief, kind."""
    runs = stops.filter("first")
    first = np.append(runs["index"].to_numpy(), stops.height).astype(np.int32)

    def short(column: str) -> np.ndarray:
        return stops[column].fill_null(NONE16).to_numpy().astype(np.int16)

    return {
        "run_first": first,
        "run_cat": runs["cat"].to_numpy().astype(np.uint8),
        "stop_place": stops["place"].to_numpy().astype(np.uint16),
        "stop_leg": stops["leg"].fill_null(NO_LEG).to_numpy().astype(np.uint16),
        "stop_class": stops["run_class"].to_numpy().astype(np.uint16),
        "stop_dwell": stops["dwell_class"].to_numpy().astype(np.uint16),
        "stop_pa": short("pa"),
        "stop_pd": short("pd"),
        "stop_da": short("da"),
        "stop_dd": short("dd"),
        "stop_flags": stops.select(pl.col("ca").cast(pl.UInt8) + pl.col("cd").cast(pl.UInt8) * 2)
        .to_series()
        .to_numpy()
        .astype(np.uint8),
        "link_from": day_links["from_stop"].to_numpy().astype(np.int32),
        "link_to": day_links["to_stop"].to_numpy().astype(np.int32),
        "link_min": np.round(day_links["min"].to_numpy() * 10).astype(np.uint16),
        "link_patience": day_links["patience"].to_numpy().astype(np.uint16),
        "link_belief": day_links["belief"].to_numpy().astype(np.uint8),
        "link_kind": day_links["kind"].to_numpy().astype(np.uint8),
    }


LINK_SCHEMA = {
    "from_stop": pl.Int32, "to_stop": pl.Int32, "min": pl.Float64, "patience": pl.Int64, "belief": pl.Int32,
    "kind": pl.Int32, "waited": pl.Int32, "informative": pl.Int32,
}  # fmt: skip


def day_turnarounds(
    stops: pl.DataFrame, platforms: pl.DataFrame, belief: pl.DataFrame, turn: dict[int, float]
) -> pl.DataFrame:
    """Links of one day: published ones, and platform candidates with the belief learned from training days."""
    ends = stops.filter("last").select("trip", "start", from_stop="index")
    begins = stops.filter("first").select("trip", "start", to_stop="index")
    learned = belief.select("trip", "trip_b", "belief", "waited", "informative")
    prior = belief.select("cat", "bucket", "prior").unique(["cat", "bucket"])
    inferred = (
        links.candidates(stops, platforms)
        .with_columns(bucket=links.layover_bucket())
        .join(learned, on=["trip", "trip_b"], how="left")
        .join(prior, on=["cat", "bucket"], how="left")
        .with_columns(belief=pl.coalesce("belief", "prior").fill_null(0.5), kind=pl.lit(1))
        .select("trip", "start", "trip_b", "start_b", "cat", "belief", "kind", "waited", "informative")
    )
    published = (
        platforms.filter(pl.col("from_trip").is_not_null())
        .join(stops.filter("first").select("trip", "start", "cat"), on=["trip", "start"])
        .select(
            trip="from_trip", start="from_start", trip_b="trip", start_b="start", cat="cat", belief=pl.lit(1.0),
            kind=pl.lit(0), waited=pl.lit(None, pl.Int32), informative=pl.lit(None, pl.Int32),
        )
    )  # fmt: skip
    return (
        pl.concat([published, inferred], how="vertical_relaxed")
        .unique(["trip_b", "start_b"], keep="first", maintain_order=True)
        .join(ends, on=["trip", "start"])
        .join(begins, left_on=["trip_b", "start_b"], right_on=["trip", "start"])
        .with_columns(min=pl.col("cat").replace_strict(turn, return_dtype=pl.Float64), patience=pl.lit(65535))
        .with_columns(pl.col("waited", "informative").fill_null(0))
        .select(
            "from_stop", "to_stop", "min", "patience", (pl.col("belief") * 100).round().cast(pl.Int32),
            "kind", "waited", "informative",
        )
        .filter(pl.col("belief") >= 5)
        .cast(LINK_SCHEMA)
    )  # fmt: skip
