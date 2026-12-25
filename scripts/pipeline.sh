#!/usr/bin/env bash
# All heavy steps after ingest.py, in pieces that can be stopped and repeated.
# RUN=<wrapper> puts something in front of every piece, for example a queue for heavy jobs.
set -euo pipefail
cd "$(dirname "$0")/.."
export OMP_NUM_THREADS=4 OPENBLAS_NUM_THREADS=2 POLARS_MAX_THREADS=4
py() { ${RUN:-} uv run python "$@"; }

[ -x engine/target/release/domino ] || ${RUN:-} scripts/build_engine.sh -q
[ -f data/sections.parquet ] || py scripts/build_network.py
for plan in .cache/plan/plan-????-??.parquet; do
  month=$(basename "$plan" .parquet); month=${month#plan-}
  compgen -G ".cache/platforms/$month-*.parquet" > /dev/null || py scripts/platforms.py "$month"
done
py scripts/fit.py constants
for split in train tree val test; do py scripts/fit.py pack "$split"; done
py scripts/fit.py noise
py scripts/connections.py
while true; do  # stops itself every few minutes with exit code 3 while days are left
  code=0; py scripts/benchmark.py simulate || code=$?
  [ "$code" = 3 ] || break
done
[ "$code" = 0 ]
py scripts/turnarounds.py
py scripts/benchmark.py score
py scripts/cases.py
