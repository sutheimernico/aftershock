#!/usr/bin/env bash
# Everything that must be green before a commit counts as done.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
echo "== python"
uv run ruff check . && uv run ruff format --check . && uv run pytest -q
echo "== engine"
(cd engine && cargo fmt --check && cargo clippy -q --all-targets -- -D warnings && cargo test -q)
echo "== web"
scripts/build_engine.sh -q
(cd web && npm run -s lint && npm run -s test && npm run -s build)
# On a shared machine the browser part runs on its own: gate.sh --no-browser, then npm run e2e
[ "${1:-}" = "--no-browser" ] || (cd web && npm run -s e2e)
echo "gate: green"
