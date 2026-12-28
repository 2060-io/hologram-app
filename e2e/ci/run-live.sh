#!/usr/bin/env bash
set -uo pipefail
OUT=${E2E_OUT:-e2e-out}
[[ $OUT = /* ]] || OUT=$PWD/$OUT
mkdir -p "$OUT/app-logs" "$OUT/junit" "$OUT/maestro"
printf '%s\n' live-alice live-bob >"$OUT/flows.txt"

node e2e/ci/adb-helper.mjs >"$OUT/adb-helper.log" 2>&1 &
HELPER=$!

run() {
  local flow=$1 serial=emulator-$2 pkg=$3 driver_port=$4 code=0
  adb -s "$serial" root >/dev/null 2>&1
  sleep 4
  timeout 60 adb -s "$serial" wait-for-device
  adb -s "$serial" shell svc power stayon true
  adb -s "$serial" logcat -v time >"$OUT/logcat-$flow.txt" 2>/dev/null &
  local logcat=$!
  timeout 1200 maestro --device "$serial" --driver-host-port "$driver_port" test \
    --format junit --output "$OUT/junit/$flow.xml" \
    --debug-output "$OUT/maestro/$flow" --test-output-dir "$OUT/maestro/$flow" --flatten-debug-output \
    -e APP_A=io.twentysixty.mobileagent.dev -e APP_B=io.twentysixty.mobileagent.st -e DEBUG_LOGS=false \
    "e2e/maestro/live/$flow.yaml" || code=1
  adb -s "$serial" pull "/data/data/$pkg/files/hologramLogs" "$OUT/app-logs/$flow" >/dev/null 2>&1
  kill "$logcat" 2>/dev/null
  return "$code"
}

run live-alice 5554 io.twentysixty.mobileagent.dev 7001 &
ALICE=$!
run live-bob 5556 io.twentysixty.mobileagent.st 7002 &
BOB=$!

CODE=0
wait "$ALICE" || CODE=1
wait "$BOB" || CODE=1
kill "$HELPER" 2>/dev/null
exit "$CODE"
