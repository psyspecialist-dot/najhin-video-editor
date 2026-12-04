#!/usr/bin/env bash
# Downloads FFmpeg + ffprobe for the Tauri sidecar convention: binaries/ffmpeg-<target-triple>[.exe]
#
#   usage: bash scripts/fetch-ffmpeg.sh [target-triple]        (default: rustc host)
#   env  : FFMPEG_URL_<TARGET_UPPER> / FFPROBE_URL_… to override a source (e.g. FFMPEG_URL_AARCH64_APPLE_DARWIN=…)
#
# Sources (all DIRECT file URLs, verified by size + magic bytes before use — never trust a 200 that is really an HTML page):
#   Windows x64  : BtbN FFmpeg-Builds win64-gpl ZIP (NVENC / QSV / AMF / x264)           → fallback: eugeneware/ffmpeg-static win32-x64
#   macOS x64    : eugeneware/ffmpeg-static darwin-x64 (VideoToolbox, static)             → fallback: osxexperts-style FFMPEG_URL override
#   macOS arm64  : eugeneware/ffmpeg-static darwin-arm64 (native Apple silicon, VideoToolbox)
# evermeet.cx is NOT used any more: its /getrelease/… endpoints return an HTML stub instead of a ZIP (CI failure 2026-12).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HERE/../apps/desktop/src-tauri/binaries"; mkdir -p "$DEST"
TRIPLE="${1:-$(rustc -vV 2>/dev/null | sed -n 's/^host: //p')}"
[ -n "$TRIPLE" ] || { echo "✖ cannot determine target triple (pass it as \$1)"; exit 1; }
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
STATIC_TAG="${FFMPEG_STATIC_TAG:-b6.1.1}"
STATIC="https://github.com/eugeneware/ffmpeg-static/releases/download/${STATIC_TAG}"

log() { printf '%s\n' "$*" >&2; }

# download URL → path; fail unless HTTP 200, > MIN bytes and the magic bytes match KIND (zip | macho | pe | any)
fetch() { # fetch <url> <out> <kind> [min_bytes]
  local url="$1" out="$2" kind="$3" min="${4:-1000000}" code
  log "  ↓ $url"
  code=$(curl -fsSL --retry 3 --retry-delay 3 --connect-timeout 20 --max-time "${FFMPEG_FETCH_TIMEOUT:-900}" -A "najhin-ci" -o "$out" -w '%{http_code}' "$url" || echo "000")
  [ "$code" = 200 ] || { log "    ✖ HTTP $code"; return 1; }
  local size; size=$(wc -c < "$out" | tr -d ' ')
  [ "$size" -ge "$min" ] || { log "    ✖ only $size bytes — not a real binary/archive (HTML stub?)"; head -c 200 "$out" >&2; echo >&2; return 1; }
  local magic; magic=$(head -c 4 "$out" | od -An -tx1 | tr -d ' \n')
  case "$kind" in
    zip)   [[ "$magic" == 504b0304* || "$magic" == 504b0506* ]] || { log "    ✖ not a ZIP (magic $magic)"; return 1; } ;;
    macho) [[ "$magic" == cffaedfe* || "$magic" == cafebabe* || "$magic" == feedfacf* ]] || { log "    ✖ not a Mach-O (magic $magic)"; return 1; } ;;
    pe)    [[ "$magic" == 4d5a* ]] || { log "    ✖ not a PE/EXE (magic $magic)"; return 1; } ;;
    any)   ;;
  esac
  log "    ✔ $((size / 1048576)) MB, ${kind} ok"
}

# gunzip-aware fetch for the ffmpeg-static assets: prefer plain binary, fall back to .gz
fetch_static() { # fetch_static <name: ffmpeg|ffprobe> <asset: darwin-x64|darwin-arm64|win32-x64> <out> <kind>
  local name="$1" asset="$2" out="$3" kind="$4"
  fetch "$STATIC/$name-$asset" "$out" "$kind" && return 0
  fetch "$STATIC/$name-$asset.gz" "$out.gz" any 1000000 && gunzip -f "$out.gz" && [ -s "$out" ] && return 0
  return 1
}

upper() { echo "$1" | tr '[:lower:]-' '[:upper:]_'; }
override() { # override <ffmpeg|ffprobe> → URL from env FFMPEG_URL_<TRIPLE> / FFPROBE_URL_<TRIPLE>
  local var; var="$(upper "$1")_URL_$(upper "$TRIPLE")"; printf '%s' "${!var:-}"
}

case "$TRIPLE" in
  x86_64-pc-windows-msvc)
    EXT=".exe"
    if [ -n "$(override ffmpeg)" ]; then
      fetch "$(override ffmpeg)" "$TMP/ffmpeg.exe" pe && fetch "$(override ffprobe)" "$TMP/ffprobe.exe" pe
    elif fetch "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip" "$TMP/ff.zip" zip 50000000; then
      unzip -q -o -j "$TMP/ff.zip" '*/bin/ffmpeg.exe' '*/bin/ffprobe.exe' -d "$TMP"
    else
      log "  BtbN unavailable → eugeneware/ffmpeg-static (no NVENC/QSV/AMF in this build, libx264 only)"
      fetch_static ffmpeg win32-x64 "$TMP/ffmpeg.exe" pe && fetch_static ffprobe win32-x64 "$TMP/ffprobe.exe" pe
    fi
    ;;
  x86_64-apple-darwin|aarch64-apple-darwin)
    EXT=""
    ASSET=$([ "$TRIPLE" = aarch64-apple-darwin ] && echo darwin-arm64 || echo darwin-x64)
    if [ -n "$(override ffmpeg)" ]; then
      fetch "$(override ffmpeg)" "$TMP/ffmpeg" macho && fetch "$(override ffprobe)" "$TMP/ffprobe" macho
    elif [ -n "${FFMPEG_ARM64_URL:-}" ] && [ "$TRIPLE" = aarch64-apple-darwin ]; then
      # legacy knob: archive containing both binaries
      fetch "$FFMPEG_ARM64_URL" "$TMP/arm.zip" any 10000000
      (cd "$TMP" && (unzip -q -o arm.zip || tar -xf arm.zip))
      mv "$(find "$TMP" -type f -name ffmpeg | head -1)" "$TMP/ffmpeg"; mv "$(find "$TMP" -type f -name ffprobe | head -1)" "$TMP/ffprobe"
    else
      fetch_static ffmpeg "$ASSET" "$TMP/ffmpeg" macho && fetch_static ffprobe "$ASSET" "$TMP/ffprobe" macho
    fi
    ;;
  *) log "✖ Unsupported target $TRIPLE — place ffmpeg-$TRIPLE and ffprobe-$TRIPLE in $DEST manually"; exit 1 ;;
esac

[ -s "$TMP/ffmpeg$EXT" ] && [ -s "$TMP/ffprobe$EXT" ] || { log "✖ download failed for $TRIPLE"; exit 1; }
mv -f "$TMP/ffmpeg$EXT" "$DEST/ffmpeg-$TRIPLE$EXT"; mv -f "$TMP/ffprobe$EXT" "$DEST/ffprobe-$TRIPLE$EXT"
chmod +x "$DEST/ffmpeg-$TRIPLE$EXT" "$DEST/ffprobe-$TRIPLE$EXT"

# macOS: strip quarantine + ad-hoc (or identity) sign so the hardened-runtime bundle accepts the sidecars
if [[ "$TRIPLE" == *apple-darwin ]] && command -v codesign >/dev/null; then
  xattr -d com.apple.quarantine "$DEST/ffmpeg-$TRIPLE" "$DEST/ffprobe-$TRIPLE" 2>/dev/null || true
  codesign --force --sign "${APPLE_SIGNING_IDENTITY:--}" --options runtime --timestamp=none "$DEST/ffmpeg-$TRIPLE" "$DEST/ffprobe-$TRIPLE" 2>/dev/null || true
fi

log "✔ FFmpeg sidecars installed in $DEST:"; ls -la "$DEST" | grep -E "ffmpeg|ffprobe" >&2
# Smoke test only when the binary can actually run here (same OS family AND arch); cross builds are just listed.
can_run=0
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)  [[ "$TRIPLE" == *apple-darwin ]] && can_run=1 ;;   # Rosetta runs x86_64 too
  Darwin-x86_64) [ "$TRIPLE" = x86_64-apple-darwin ] && can_run=1 ;;
  MINGW*|MSYS*|CYGWIN*) [ "$TRIPLE" = x86_64-pc-windows-msvc ] && can_run=1 ;;
esac
if [ $can_run = 1 ]; then
  "$DEST/ffmpeg-$TRIPLE$EXT" -hide_banner -version | head -1 >&2 || { log "✖ ffmpeg does not run"; exit 1; }
  "$DEST/ffmpeg-$TRIPLE$EXT" -hide_banner -encoders 2>/dev/null | grep -E "nvenc|qsv|amf|videotoolbox|libx264" | sed 's/^/    /' >&2 || true
else
  log "  (cross-target download: execution smoke test skipped on $(uname -s)/$(uname -m))"
fi
