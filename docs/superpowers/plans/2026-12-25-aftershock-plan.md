# Plan (hardest risk first)
1. [x] Real data in hand, trains linked across stops, reporting holes detected
2. [x] Ingest: quality gate, day tables, tests
3. [x] Geometry: OSM rail graph, routes between stops, passes, sections
4. [ ] Links: turnaround and connection posteriors, headway evidence
5. [x] Rust engine: event simulation, blockade, trace, abduction identity, WASM
6. [ ] Learned residuals, forecast mode, calibration
7. [ ] Benchmark against baselines, ablation, case studies
8. [x] Web: map, scrubber, what-if, side panel, Bildfahrplan, origin trace
9. [ ] Independent code and design review, fixes, README, final gate

## Outcome (2026-12-25)
Done: all tasks except the connections part of 4 (dropped: the data does not show them) and the ablations of 7. Deviations: a second
scoring after a bug fix plus a confirmation on fresh days; case studies show that the forecast ranges are too narrow
during closures (corrected 2026-12-27: this said "what-if ranges", which were not measured).
Results: `README.md`. Open points: `PROJECT.md`.

State review (screenshots at 1440 and 390 px, tour also at 820 px, each looked at; second look after the design review):

| State | Verdict |
|---|---|
| start, closure ahead / running / over | ok after fix: held trains turn yellow while they wait, closure mark visible |
| train card, chain, jump from the list | ok after fix: map moves above the card on a phone |
| closure without effect | ok, says why and what to try |
| two hours at Frankfurt | ok after fix: average per train instead of a sum of 500,000 minutes |
| real day, station card, station on a phone | ok after fix: tap hits the station, not the track |
| Stringline | ok after fix: waiting is a flat line, fields readable on a phone |
| Track Record, top and end | ok |
| search with and without hits, info text open | ok after fix |
| data cannot be loaded | ok, checked by test only |
| another day, reduced motion | ok, checked by test only |
| keyboard focus on the timeline | ok after fix, clearly visible |

Polish round, same day (20 states at 1440x900, 1280x800, 820x1180 and 390x844; marks in PROJECT.md):

| State | Verdict |
|---|---|
| same train chosen twice | ok after fix: the map went black (zero divided by zero in the camera) |
| real train, Backtrack | ok after fix: a punctual train was named as the cause; unexplained minutes are now stated |
| Stringline | ok after fix: coloured by the delay at each point, not by the worst of the line |
| phone, start | ok after fix: speed can be changed, all three results show without scrolling |
| train card at 820 px | ok after fix: docks below the map instead of covering the train |
| keyboard focus on the mode switch | ok after fix: the ring was clipped |
