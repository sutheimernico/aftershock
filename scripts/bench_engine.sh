#!/usr/bin/env bash
# Timing of the engine for a 30 minute closure, and the check against a full rerun on real days -> results/engine.txt
# Usage: bench_engine.sh YYYY-MM-DD ...
set -euo pipefail
cd "$(dirname "$0")/.."
place=$(uv run python -c "
import polars as pl
print(pl.read_parquet('data/places.parquet').filter(pl.col('name') == 'Hannover Hbf')['place'][0])")
{
  echo "# Hannover Hbf closed 08:00 to 08:30, 21 draws. Mismatches are counted over every event and must be 0."
  echo "machine: $(nproc) threads, load average at start $(cut -d' ' -f1 /proc/loadavg)"
  for day in "$@"; do
    echo "== $day"
    engine/target/release/domino bench .cache/packs/net.bin ".cache/packs/test/$day.bin" "$place"
  done
} | tee results/engine.txt
