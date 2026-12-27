# Aftershock: Project (Source of Truth)

Shows and predicts how train delays spread through the German rail network, on real delay data, with honest uncertainty.
Independent hobby project, not affiliated with Deutsche Bahn.

Spec: `docs/superpowers/specs/2026-12-25-aftershock-design.md` · Plan: `docs/superpowers/plans/2026-12-25-aftershock-plan.md`

## Acceptance criteria
- Real days replay in the browser, all trains of the day; a what-if answers interactively and nationwide.
- Forecasts measured on unseen days against strong baselines; every number has a command and a result file.
- Observed and inferred links are distinguishable in data and UI. Gate green, demo starts with one command.

## Status
2026-12-25, afternoon: v1 complete on `feat/v1`, nothing pushed. Numbers with command and file: README, "Results".
- Forecast scored on 14 test days, bug found through that score and fixed, scored again, then confirmed once on 7 fresh days. No
  model change is allowed after that; new findings go to the list below.
- 12 real standstills replayed. The ranges of the forecast are too narrow there (43 % instead of 80 %). The ranges the what-if
  shows were never measured; until 2026-12-27 the README and the app wrongly gave the 43 % as theirs.
- Code review and design review done by independent agents; findings fixed except the ones below.

Open, most important first:
1. What-if ranges need the model's own error, not only its random draws. Needs new days to test on.
2. 60 fps is only reached on the real day (`results/frames.json`); not measured on an unthrottled machine.
3. The end-to-end suite passes on the integrated GPU; under software rendering it was not completed.
4. Ablations (`simulate no_turnarounds`, `run_only`) were not run, so it is unknown which part of the network helps.
5. From the code review: re-ingest keeps old rows; cancellations count as known at the planned time; extra stops; trains of the
   previous day are missing after midnight.
6. Design mark is 3.8, below the target of 4.0. Open from the last marking: the results stand as a tight range above the note that
   the ranges are too narrow; the train list starts below the fold on laptops; the ring around "Abspielen" looks like keyboard
   focus; map names cut at the edge of a phone; single words on a last line at 820 px; "höchstens" reads like an estimate; no
   sentence under the name that says what Aftershock is; the ring does not show how many trains wait.

### Design marks (one independent reviewer per row, rubric `anti-slop` section 5, from stills; motion never marked)
| When | Mark of 5 | Result |
|---|---|---|
| first review, v1 | 3.3 | fail |
| polish round, before fixes | 3.5 | fail, one knock-out (phone text and tap sizes) |
| polish round, after fixes, same reviewer | 3.8 | fail, no knock-out left |

Fixed after the last mark and therefore not marked: Backtrack named a "largest loss" of 3 min for a train that was 51 min late
before the trace broke off; the buttons of the train card were cut on phones.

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

- Second scoring after the bug fix, with a frozen list of fresh days as the headline (2026-12-25).
- Fresh days are the last 7 usable, never scored days of the test period, not 7 days in a row: every third day had been scored.
- "Extra minutes" summed over all stops was replaced by the average extra delay per train; the sum meant nothing to a visitor.

## Needs Nico
- A look at the app on his own screen.
