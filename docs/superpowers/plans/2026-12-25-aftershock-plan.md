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
Open: 4 (connections dropped), 6 (residuals done, calibration not run), 7 (written, not run), 9 (code review done and serious
findings fixed; design review, end-to-end tests and final gate missing). Details and next steps: `PROJECT.md`.
