#!/usr/bin/env bash
# One-shot local build of the standalone desktop app (run ON the target OS — the toolchain is native).
#   macOS : ./scripts/build-desktop.sh            → .dmg + .app  (current arch)
#           ./scripts/build-desktop.sh universal  → universal .dmg (needs both rust targets)
#   Windows (Git Bash / PowerShell via bash): ./scripts/build-desktop.sh → NSIS .exe + .msi
# Prereqs: Node 20 + pnpm 9, Rust stable (rustup), Xcode CLT (macOS) / VS Build Tools + WebView2 (Windows).
set -euo pipefail
cd "$(dirname "$0")/.."
MODE="${1:-}"
echo "▶ deps"; pnpm install --frozen-lockfile
echo "▶ FFmpeg sidecars"; bash scripts/fetch-ffmpeg.sh
echo "▶ Rust tests"; (cd apps/desktop/src-tauri && cargo test --release)
echo "▶ UI + standalone audit"; pnpm --filter @najhin/desktop build:ui && node ../scripts/check-standalone.mjs apps/desktop/dist
echo "▶ bundle"
case "$(uname -s)" in
  Darwin)
    if [ "$MODE" = universal ]; then rustup target add aarch64-apple-darwin x86_64-apple-darwin; pnpm --filter @najhin/desktop build:mac:universal
    else pnpm --filter @najhin/desktop tauri build; fi
    echo "✔ open apps/desktop/src-tauri/target/*/release/bundle/dmg/ (or target/release/bundle/dmg/)";;
  MINGW*|MSYS*|CYGWIN*|Windows_NT) pnpm --filter @najhin/desktop tauri build; echo "✔ see apps/desktop/src-tauri/target/release/bundle/{nsis,msi}/";;
  *) pnpm --filter @najhin/desktop tauri build; echo "✔ Linux bundle built (recorder is Windows/macOS only)";;
esac
