# Aftershock

How a train delay spreads through the German rail network, on real delay data. Block a station or a line, watch the
chain reaction on the map, and ask any late train where its delay came from.

Independent hobby project, not affiliated with Deutsche Bahn. (The folder and the packages are still called `domino`.)

## Run it

```bash
cd web && npm ci && npm run dev      # http://127.0.0.1:5320
```

The derived data for the shipped days and the compiled engine are in the repository. Nothing else is needed.

| Feature | What it does |
|---|---|
| **Red Signal** | Block a place or a section from a chosen time for a chosen time. The day is rerun with the closure; the lamps show the extra delay. 200 random draws give the range. |
| **Backtrack** | Follows the binding constraint of a late train back, train by train, to where the delay began. |
| **Stringline** | Space-time diagram of a line: real day thin, rerun coloured. |
| **Track Record** | The measured errors of the model, including where a simpler method is better. |

## How it works

A day is an event-activity network: every arrival, departure and pass of a train (about 850,000 events for 38,000 runs) is a node, and
every reason to wait is a constraint.

| Constraint | Where it comes from | Status |
|---|---|---|
| run and dwell time | timetable; minimum times from trains that were catching up | observed |
| turnaround: the next run uses the same train set | a few are published; the rest is inferred from platform and time and tested against history | mostly **inferred** |
| headway: two trains on the same track section | geometry from OpenStreetMap routing, gaps from the data | **inferred** |

**What-if (Red Signal).** Abduction, action, prediction: the engine explains the real day, keeps what no constraint
explains as a residual per event, adds the closure and reruns. Without a closure the rerun returns the real day minute
for minute (tested on every event). Only events the closure can reach are recomputed; a property test compares
400 random worlds with a full rerun, event by event.

**Forecast.** From a moment of the day, using only what had happened by then, the same network is simulated 100 times with
residuals drawn from distributions learned on training days. This is what the benchmark measures.

The engine is Rust without dependencies, compiled natively and to WebAssembly (plain C interface). The map is raw WebGL2.

```
engine/     event network, incremental counterfactual, full rerun as oracle, forecast, report, trace, wasm interface
src/domino/ ingest and quality rules, OSM routing, link inference, residual tables, scoring
scripts/    pipeline.sh runs everything from the raw files; gate.sh is the check before a commit
web/        React for the panels, WebGL2 for the map, two or three workers for the random draws
```

RESULTS_GO_HERE
