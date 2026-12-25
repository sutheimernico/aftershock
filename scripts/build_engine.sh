#!/usr/bin/env bash
# Engine for the command line and for the browser (web/public/engine.wasm).
set -euo pipefail
export PATH="$HOME/.cargo/bin:$PATH"
cd "$(dirname "$0")/../engine"
cargo build --release "$@"
cargo build --release --lib --target wasm32-unknown-unknown "$@"
cp target/wasm32-unknown-unknown/release/domino_engine.wasm ../web/public/engine.wasm
