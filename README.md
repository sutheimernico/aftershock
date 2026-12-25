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
1,500 random worlds with a full rerun, event by event.

**Forecast.** From a moment of the day, using only what had happened by then, the same network is simulated 100 times with
residuals drawn from distributions learned on training days. This is what the benchmark measures.

The engine is Rust without dependencies, compiled natively and to WebAssembly (plain C interface). The map is raw WebGL2.

```
engine/     event network, incremental counterfactual, full rerun as oracle, forecast, report, trace, wasm interface
src/domino/ ingest and quality rules, OSM routing, link inference, residual tables, scoring
scripts/    pipeline.sh runs everything from the raw files; gate.sh is the check before a commit
web/        React for the panels, WebGL2 for the map, two or three workers for the random draws
```

## Results so far

**The forecast is not evaluated yet.** The benchmark (`scripts/benchmark.py`, strict split by month, test days from
September and October 2026) is written, but its simulation did not finish. There is no claim about accuracy, and none
that the network beats a simpler method.

| What | Measured | Command, file |
|---|---|---|
| Inferred turnarounds, August (not used for fitting), 12 days | where a link is published and the platform rule has a candidate, it names the same run in 97.1 % of 10,703 cases | `scripts/turnarounds.py`, `results/turnarounds.json` |
| Same days, first run came in too late | the second run waited in 94.5 % (regional) and 90.8 % (S-Bahn) of believed pairs; 17.1 % and 16.3 % expected by chance. Long distance: 70.2 % of only 57 | same |
| Track routing | 99.88 % of leg traffic routed on OpenStreetMap tracks | log line of `scripts/build_network.py`, no result file |

## Limits

- **Connections between trains are not modelled.** No train waits for passengers of another one.
- A closure diverts and cancels nothing. Freight trains and trains without live data are missing.
- What-if results are model output, not proof of cause.
- 108,595 of 112,261 platform pairs are believed to be turnarounds; the data almost never says so directly.
- Headways are only set where the data show no trains side by side, so queues are understated.
- Trains of the previous day are missing after midnight.
- Under software rendering (SwiftShader) the page once froze after clicking a train. Fixed by drawing the text layer on the
  CPU there; the regression test is written, but the end-to-end suite has never run. Not seen on a real GPU.

## Data and licences

Timetable and delays: Deutsche Bahn, collected by
[piebro/deutsche-bahn-data](https://huggingface.co/datasets/piebro/deutsche-bahn-data) (CC BY 4.0), cleaned and extended with own
calculations. Tracks: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL). Stations:
[trainline-eu/stations](https://github.com/trainline-eu/stations) (ODbL). `data/` and `web/public/data/` are derived from these and
keep their licences.

