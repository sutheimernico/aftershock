# Aftershock: Project (Source of Truth)

Shows and predicts how train delays spread through the German rail network, on real delay data, with honest uncertainty.
Independent hobby project, not affiliated with Deutsche Bahn.

Spec: `docs/superpowers/specs/2026-12-25-aftershock-design.md` · Plan: `docs/superpowers/plans/2026-12-25-aftershock-plan.md`

## Acceptance criteria
- Real days replay in the browser, all trains of the day; a what-if answers interactively and nationwide.
- Forecasts measured on unseen days against strong baselines; every number has a command and a result file.
- Observed and inferred links are distinguishable in data and UI. Gate green, demo starts with one command.

## Status
2026-12-25 11:40, stopped. The night run lost 06:06 to 11:33 because the machine slept. Everything below is on `feat/v1`.
- Works: ingest, network on real tracks, fit on 60 training days, turnaround check, engine (native, WASM), web app with
  Red Signal, Backtrack and Stringline on one real day (2026-09-10).
- **Not evaluated: no forecast score, no case studies, no engine timing on the final model.** Track Record says so in the UI.
- Never run: end-to-end tests, full `scripts/gate.sh`. No independent design review. Last UI edits (labels, date picker,
  timeline label, Stringline time window) were not looked at in a browser.
- Simulated with the final fit (commit "fix(headways)", net.bin of 05:52): tree days 2026-02-04, 02-22, 03-10. All other
  files in `.cache/forecasts/` are older and are redone automatically. Missing: 7 tree, 6 August and 14 test days.

Next, in this order:
1. `scripts/benchmark.py simulate full` until it stops exiting with 3 (27 days, about 1 minute each), then `score`. Test days
   are fixed by `STEP`; if some are missing, score the complete ones in calendar order and state n. No model change after the
   first test score.
2. `scripts/cases.py`, then `export_web.py` with several test days; check the Track Record table in the browser.
3. Regression test: a 30 minute closure dies out in a plausible time (headway bug, see Decisions).
4. `npm run e2e`, then the full gate. Independent design review with screenshots at 1440, 820, 390.
5. Ablations (`simulate no_turnarounds`, `run_only`), `scripts/bench_engine.sh`, frame rate on the integrated GPU.
6. Open review points: re-ingest keeps old rows; cancellations count as known at the planned time; extra stops.

## Team
| Role | Does | Model |
|---|---|---|
| Head (Fahrdienstleiter) | engine, statistics, integration, final say | Opus |
| Builder | one narrow brief, separate directory | Opus |
| Code reviewer | leakage, correctness, statistics; read-only | Opus |
| Design reviewer | screenshots and film strips against the anti-slop rubric; read-only | Opus |

## Decisions
- 2026-12-25 Data: piebro/deutsche-bahn-data (CC BY 4.0, all stations, no account) instead of Bahn-Vorhersage (the open
  data page returned no content). No GTFS: planned times are in the delay data itself.
- 2026-12-25 Buses excluded. S-Bahn included: it shares stations and partly tracks.
- 2026-12-25 Split by month, fixed before any model ran.
- 2026-12-25 Product name Aftershock; folder, packages and the `domino` binary keep the old name for now.
- 2026-12-25 Routing in bulk with scipy (one shortest-path tree per station); a test proves equal paths to the single search.
- 2026-12-25 Headways come from all trains that enter a section, not only from departures. With departures alone, sections
  with several tracks looked like one track, and a 30 minute closure grew all day (44 to 440 trains instead of about 32).
  Where the data show trains side by side the headway is 0: queues are understated rather than invented.
- 2026-12-25 A turnaround only counts as proven or refuted on days when the first run came in at or after the second one's
  departure time. Before, punctual departures counted as proof (found by the code review).
- 2026-12-25 A canvas over the map is drawn by the CPU when WebGL is emulated: with SwiftShader an accelerated 2D canvas on
  top of WebGL stopped the page from producing frames. Not seen on a real GPU.
- 2026-12-25 Connections between passengers' trains are not modelled; `scripts/connections.py` is a study that has not run on the final fit.

## Needs Nico
- Decision on publishing (nothing is pushed). A look at the app on his own screen.
