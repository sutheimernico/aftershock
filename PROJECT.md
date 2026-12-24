# domino: Project (Source of Truth)

Shows and predicts how train delays spread through the German rail network, on real delay data, with honest uncertainty.
Independent hobby project, not affiliated with Deutsche Bahn.

Spec: `docs/superpowers/specs/2026-12-25-domino-design.md` · Plan: `docs/superpowers/plans/2026-12-25-domino-plan.md`

## Acceptance criteria
- Real days replay in the browser, all trains of the day; a what-if answers interactively and nationwide.
- Forecasts measured on unseen days against strong baselines; every number has a command and a result file.
- Observed and inferred links are distinguishable in data and UI. Gate green, demo starts with one command.

## Status
2026-12-25 00:15: scaffold, data source verified.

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

## Needs Nico
- Decision on publishing (nothing is pushed). Look at it on a real GPU.
