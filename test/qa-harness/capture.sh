#!/bin/bash
# Capture v3 evidence: start / mid-run (target m) / game-over at 1280x800,
# plus 680x380 side-by-side sheets vs sample-rapids.png.
#
# Usage: bash test/qa-harness/capture.sh [targetMeters] [outdir]
#   targetMeters default 600; outdir default test/evidence/v3
# Run from the repository root. Server and Chrome share this shell (a
# detached server dies with the parent and Chrome gets ERR_CONNECTION_REFUSED).
set -u
cd "$(dirname "$0")/../.." || exit 1
TARGET="${1:-600}"
OUT="${2:-test/evidence/v3}"
mkdir -p "$OUT"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FLAGS="--headless=new --enable-unsafe-swiftshader --hide-scrollbars --virtual-time-budget=15000 --run-all-compositor-stages-before-draw"

python3 test/qa-harness/build.py "$TARGET" || exit 1

python3 -m http.server 8090 >/dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1

shot() { # shot <url> <out> <w> <h>
  local UD; UD=$(mktemp -d)
  "$CHROME" $FLAGS --window-size="$3,$4" --screenshot="$2" --user-data-dir=$UD "$1" 2>/dev/null
  echo "capture $2 exit=$?"
}

BASE="http://127.0.0.1:8090"
shot "$BASE/index.html"                        "$OUT/start-1280.png"      1280 800
shot "$BASE/test/qa-harness/running.html"      "$OUT/midrun-1280.png"     1280 800
shot "$BASE/test/qa-harness/gameover.html"     "$OUT/gameover-1280.png"   1280 800

# 680x380 equivalents (same framing, matching the sample's aspect).
shot "$BASE/index.html"                        "$OUT/start-680.png"       680 380
shot "$BASE/test/qa-harness/running.html"      "$OUT/midrun-680.png"      680 380
shot "$BASE/test/qa-harness/gameover.html"     "$OUT/gameover-680.png"    680 380

# Copy the reference sample in for the sheets.
cp "/Users/dylan/River Pilot/visual-overhaul-reference/sample-rapids.png" "$OUT/sample-rapids.png"

ls -la "$OUT"