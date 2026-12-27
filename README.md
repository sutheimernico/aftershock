# Aftershock

How a train delay spreads through the German rail network, on real delay data. Block a station or a line, watch the
chain reaction on the map, and ask any late train where its delay came from.

**[Try it in the browser](https://sutheimernico.github.io/aftershock/)** (German interface, about 20 MB of data)

Independent hobby project, not affiliated with Deutsche Bahn. (The folder and the packages are still called `domino`.)

![A closure of Hannover Hbf and one of the trains it holds](docs/screenshots/train.png)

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

## Results

Forecast of arrival delays, 100 simulated futures from five moments per day (07:00 to 20:00), using only what had happened by
then. Trained on days up to July 2026, calibrated on August, tested on September and October. Baselines: the delay stays
as it is, the usual delay of this train, and gradient boosting without the network. "Together" is the same boosting with
the network forecast as extra input. One in four arrivals is sampled at each moment, so the same arrival can be
forecast more than once. The counts below are the forecasts 5 to 150 minutes ahead that the tables contain;
`scored_arrivals` in the setup file also counts those outside that range.

**The first score of the test days** (14 days, 905,846 scored forecasts, commit 5fca919, `results/first_score/`):

| Mean absolute error, minutes, at | 15 min | 30 min | 60 min | 120 min |
|---|---|---|---|---|
| network + boosting | **1.62** | **2.24** | **2.56** | **2.75** |
| network alone | 1.84 | 2.48 | 2.80 | 2.98 |
| boosting without network | 1.74 | 2.36 | 2.64 | 2.80 |
| delay stays as it is | 1.90 | 2.59 | 2.91 | 3.07 |
| usual delay of this train | 2.26 | 2.61 | 2.76 | 2.86 |

The network alone lost to boosting everywhere. In long distance it was off by 12 minutes where "stays as it is" was off by 5.
That outlier was a bug: a train between two stops queued behind trains that were seen after it. It was fixed with a regression test
(8ed21ba), nothing else was changed, and 7 days that nobody had scored were frozen in
`results/confirmation_days.json` before the next run (34c79e4).

**Confirmation on those 7 fresh days** (456,414 scored forecasts, `results/confirmation.csv`). This is the number that counts:

| Mean absolute error, minutes, at | 15 min | 30 min | 60 min | 120 min |
|---|---|---|---|---|
| network + boosting | **1.68** | **2.33** | **2.68** | **2.89** |
| network alone | 1.76 | 2.44 | 2.83 | 3.06 |
| boosting without network | 1.82 | 2.46 | 2.78 | 2.94 |
| delay stays as it is | 1.98 | 2.68 | 3.05 | 3.23 |
| usual delay of this train | 2.31 | 2.70 | 2.87 | 2.99 |
| **Gain of the network over boosting alone** | 7.8 % | 5.5 % | 3.5 % | 2.0 % |

- The gain is small and shrinks with the horizon. By pinball loss it is 8.1, 6.3, 4.5 and 2.9 %; the 95 % intervals over
  resampled days exclude zero, but seven days are few.
- **The network alone still loses to boosting at 60 and 120 minutes**, and at 120 minutes also to the usual delay of the train.
- Pinball loss, network + boosting against boosting: 0.65/0.71, 0.89/0.95, 1.03/1.08, 1.12/1.15.
- The 80 % range holds 83 to 84 % of arrivals (together) and 85 to 86 % (network alone), so it is slightly too wide.
- Long distance (4.5, 5.6, 7.2, 8.9 minutes together; 4.7, 5.7, 7.4, 9.1 boosting) stays hard. Its 80 % range holds only 77 to 79 %.

**The same 14 days after the fix** (`results/benchmark.csv`): 1.60, 2.22, 2.55, 2.74 together, 1.67, 2.33, 2.69, 2.91 alone. The
bug was found through these days, so this is no longer an untouched test.

Reproduce: `scripts/pipeline.sh`, or `scripts/benchmark.py simulate full` (about 14 minutes for all 37 days at 2.5 cores) and
`scripts/benchmark.py score` (about 17 minutes). Setup, days and fixed errors: `results/benchmark_setup.json`.

### Real standstills

On 12 test days the model was told that a station had stopped and for how long, ten minutes in, and had to predict the next four
hours (`scripts/cases.py`, `results/cases.json`; the largest standstill of each day, days with mostly cancelled trains left out).

| Mean absolute error, minutes | told | not told | delay stays |
|---|---|---|---|
| trains due at the station (1,312 arrivals) | 13.3 | 24.4 | 29.8 |
| trains that never call there but were expected to be hit (286 arrivals, 9 days) | 16.1 | 22.6 | 25.8 |

- **Told about the closure, the 80 % range of the forecast held only 43 % and 44 % of these arrivals.**
- **The ranges Red Signal shows are different ones, and they do not hold.** They vary only the inferred links and the use of slack.
  Checked on 128 other standstills (83 in November, 45 in July 2026, days nothing was fitted on), they held 7.3 % and 10.9 % of
  the trains instead of 80 %, the number of trains in 1.2 % and 0 % of the standstills, the average minutes in 2.4 % and 4.4 %.
  Red Signal and Track Record say so. Method: `docs/superpowers/specs/2026-12-27-honest-ranges.md`; figures:
  `results/ranges_proof.json`, `engine_draws`. The code for this check and wider ranges come with the next version.
- In all 12 cases the trains due at the station came later than predicted.
- For trains elsewhere, knowing about the closure made the forecast worse on 3 of 9 days, most of all at Stuttgart Nord (16.3 against
  5.8 minutes).

### Other measurements

| What | Measured | Command, file |
|---|---|---|
| Inferred turnarounds, August (not used for fitting), 12 days | where a link is published and the platform rule has a candidate, it names the same run in 97.1 % of 10,703 cases | `scripts/turnarounds.py`, `results/turnarounds.json` |
| Same days, first run came in too late | the second run waited in 94.5 % (regional) and 90.8 % (S-Bahn) of believed pairs; 17.1 % and 16.3 % expected by chance. Long distance: 70.2 % of only 57 | same |
| Rerun after a closure (30 min, Hannover Hbf), 3 days, 2 throttled cores | median 1.1 to 2.6 ms, worst 4.5 ms; a full rerun of the day takes 390 to 490 ms. Same result on every event, and without a closure the real day comes back exactly | `scripts/bench_engine.sh`, `results/engine.txt` |
| Frame time, Intel Iris Xe through WSL, 1440x900, laptop throttled and busy | median 16.8 ms on the real day with 2,194 trains, 33 ms with a closure or a chosen train; 3 to 4 ms of it is script. **60 fps is not reached throughout.** | `web/e2e/frames.mjs`, `results/frames.json` |
| Track routing | 99.88 % of leg traffic routed on OpenStreetMap tracks | log line of `scripts/build_network.py`, no result file |

## Limits

- **Connections between trains are not modelled.** No train waits for passengers of another one.
- What-if ranges cover only which links exist and how much slack is used. They contain neither everyday randomness nor the
  model's own errors, and hold only about one train in ten.
- Cancelled trains stay cancelled in every rerun and have no lamp. The app counts them and says where a train ended early, but
  the data gives no reason, and the model never cancels a train itself.
- A closure diverts and cancels nothing. Freight trains and trains without live data are missing.
- What-if results are model output, not proof of cause.
- 108,595 of 112,261 platform pairs are believed to be turnarounds; the data almost never says so directly.
- Headways are only set where the data show no trains side by side, so queues are understated.
- Trains of the previous day are missing after midnight.
- **Two of the four days in the app have a reporting gap at night**: 20 September about 01:30 to 04:00, 26 September about 02:00 to
  04:00. The source says "exactly on time" there instead of nothing (85 to 91 % of events in the worst half hour, 46 % is usual), so
  trains look punctual without anyone knowing. The hours after midnight at the end of these days have too few trains to judge and
  are unknown. The rule for usable days only looks at 05:00 to 22:59 and cannot see this. Most weekend nights in September and
  October have such a gap. The benchmark (forecasts from 07:00 on) and the standstills (from 06:00 on) do not use these hours.
- Under software rendering (SwiftShader) the page once froze after clicking a train. Fixed by drawing the text layer on the
  CPU there; the regression test is written, and passes on the GPU of the test laptop. The suite was not completed under software rendering.

## Data and licences

Timetable and delays: Deutsche Bahn, collected by
[piebro/deutsche-bahn-data](https://huggingface.co/datasets/piebro/deutsche-bahn-data) (CC BY 4.0), cleaned and extended with own
calculations. Tracks: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL). Stations:
[trainline-eu/stations](https://github.com/trainline-eu/stations) (ODbL). `data/` and `web/public/data/` are derived from these and
keep their licences: the track and station data are available under the ODbL. The code is MIT, the fonts are under the SIL Open Font
License (`web/public/font-licenses.txt`).

