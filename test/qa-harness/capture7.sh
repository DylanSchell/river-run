#!/bin/bash
# Iteration 8 aspect check: serve, shoot late + midrun at 680x800, stop server.
set -u
cd "$(dirname "$0")/../.." || exit 1
OUT="test/evidence/v3-fix6"
mkdir -p "$OUT"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FLAGS="--headless=new --enable-unsafe-swiftshader --hide-scrollbars --run-all-compositor-stages-before-draw"

python3 -m http.server 8094 >/dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
for i in 1 2 3 4 5 6 7 8 9 10; do
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8094/index.html)
  [ "$code" = "200" ] && break
  sleep 1
done
echo "server=$code"

UD=$(mktemp -d)
"$CHROME" $FLAGS --virtual-time-budget=25000 --window-size=680,380 --screenshot="$OUT/late-680.png" --user-data-dir=$UD http://127.0.0.1:8094/test/qa-harness/late.html 2>/dev/null
echo "late=$?"
UD2=$(mktemp -d)
"$CHROME" $FLAGS --virtual-time-budget=15000 --window-size=680,380 --screenshot="$OUT/midrun-680.png" --user-data-dir=$UD2 http://127.0.0.1:8094/test/qa-harness/running.html 2>/dev/null
echo "mid=$?"
ls -la "$OUT"