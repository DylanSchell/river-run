#!/bin/bash
set -u
cd "$(dirname "$0")/../.." || exit 1
OUT="${1:-test/evidence/v3-fix5}"
mkdir -p "$OUT"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FLAGS="--headless=new --enable-unsafe-swiftshader --hide-scrollbars --virtual-time-budget=15000 --run-all-compositor-stages-before-draw"

python3 -m http.server 8092 >/dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1

BASE="http://127.0.0.1:8092"
UD=$(mktemp -d)
"$CHROME" $FLAGS --window-size=1280,800 --screenshot="$OUT/late-1280.png" --user-data-dir=$UD "$BASE/test/qa-harness/late.html" 2>/dev/null
echo "late exit=$?"
UD2=$(mktemp -d)
"$CHROME" $FLAGS --window-size=1280,800 --screenshot="$OUT/midrun-1280.png" --user-data-dir=$UD2 "$BASE/test/qa-harness/running.html" 2>/dev/null
echo "midrun exit=$?"
ls -la "$OUT"