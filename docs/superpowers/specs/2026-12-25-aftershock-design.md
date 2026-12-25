# Aftershock: design

"Hannover is blocked for 30 minutes": show the chain reaction through a real operating day, with honest uncertainty.

## Data
- Stop events (planned and actual arrival/departure, minute resolution, all stations since 2025-11):
  `piebro/deutsche-bahn-data` on Hugging Face, CC BY 4.0, from the DB Timetables API.
- Station coordinates: trainline-eu/stations, ODbL. Track geometry: OpenStreetMap via Geofabrik, ODbL.
- **Trap:** when the upstream poller misses a window, the monthly files report delay 0, not null. Days are only used
  if no daytime hour shows an implausible share of exact zeros (`domino.quality`). The rule is fixed before modelling.

## Split (by date, fixed before the first model run)
train: clean days 2025-12 to 2026-07 · validation/calibration: 2026-08 · test: clean days 2026-09 and 2026-10.

## Event-activity network of one day
Nodes: arrivals, departures and passes (a non-stopping train at a station on its routed path). Activities:
| activity | source | constraint |
|---|---|---|
| run | observed | arrival >= previous departure + minimum run time |
| dwell | observed | departure >= arrival + minimum dwell, and never before the timetable |
| turnaround | inferred, posterior from history | first departure of B >= last arrival of A + minimum turnaround |
| connection | inferred, posterior from history | departure waits for feeder up to a learned limit |
| headway | inferred from geometry and observed gaps | two trains enter the same directed section >= h apart |
Observed and inferred links stay separate in data, engine statistics and UI.

## Engine (Rust, native + WASM)
Discrete-event form of the max-plus recursion: an event fires at the maximum over its constraints. Section order is not
fixed by the timetable; trains claim a section in the order they are ready, so a queue behind a blockade dissolves with
headway spacing and trains can swap order. Two modes, one engine:
1. **What-if (abduction, action, prediction).** From the real day infer each activity's residual (what the constraints do
   not explain). Replaying residuals reproduces the real day exactly (tested identity). Then add the disruption and rerun.
   Difference = extra delay. Monte Carlo over slack use, inferred links and headways gives the band.
2. **Forecast.** At time T only events with actual time <= T are known. Residuals after T are sampled from distributions
   learned on training days. Quantiles are calibrated on the validation month.

Every fired event stores its binding constraint, so "why is this train late" is a pointer walk back to the origin.

## Proof
Snapshots on unseen days, horizons 15/30/60/120 min, same information for every model:
persistence · historical median per train/line and station · LightGBM quantiles without network features · network
simulation · LightGBM with network features. MAE, pinball/CRPS, 80 % coverage. Losses are reported as prominently as wins.
Ablation: engine without each inferred link type. Case studies: large real disruption days from the test period.

## Product
Signal-box panel (Stelltisch): muted grey-green tiles, fine white tracks, lamps that turn yellow and red. The map is the
page. Scrub time, click a station or line, set start and duration, watch the wave; side panel with affected trains,
recovery time, delay minutes, critical links; space-time diagram of a line; origin trace for a train.
Raw WebGL2 for tracks and trains; engine in web workers. German copy. Independent of Deutsche Bahn, said in the UI.
