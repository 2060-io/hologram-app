#!/usr/bin/env bash
set -uo pipefail
TAGS=${1:?usage: run-flows-ios.sh <maestro tags> [shard index] [shard count]}
SHARD=${2:-0}
SHARDS=${3:-1}
UDID=${UDID:?UDID is required}
OUT=${E2E_OUT:-e2e-out}
[[ $OUT = /* ]] || OUT=$PWD/$OUT
APP_IDS="io.2060.mobileagent.dev io.2060.mobileagent.st"
mkdir -p "$OUT/recordings" "$OUT/app-logs" "$OUT/junit" "$OUT/maestro"

flow_tags() {
  awk '/^---/ { exit }
    /^tags:/ { sub(/^tags:[ \t]*/, ""); gsub(/[][,]/, " "); print; list = 1; next }
    list && /^[ \t]*- / { sub(/^[ \t]*- /, ""); print; next }
    { list = 0 }' "$1" | tr -s ' \t' '\n'
}

FLOWS=()
for flow in e2e/maestro/*/*.yaml; do
  [[ $flow == */subflows/* ]] && continue
  tags=" $(flow_tags "$flow" | tr '\n' ' ') "
  [[ $tags == *" android-only "* ]] && continue
  for tag in ${TAGS//,/ }; do
    [[ $tags == *" $tag "* ]] && FLOWS+=("$flow") && break
  done
done
SELECTED=()
i=0
while read -r flow; do
  [[ -z $flow ]] && continue
  ((i % SHARDS == SHARD)) && SELECTED+=("$flow")
  i=$((i + 1))
done < <(printf '%s\n' ${FLOWS[@]+"${FLOWS[@]}"} | grep -E "${FLOW_FILTER:-.}" | sort)
FLOWS=(${SELECTED[@]+"${SELECTED[@]}"})
((${#FLOWS[@]} == 0)) && { echo "no flow with the tags $TAGS matches ${FLOW_FILTER:-.}"; exit 1; }
echo "runs ${#FLOWS[@]} flows"
printf '%s\n' "${FLOWS[@]}" | xargs -n1 basename -s .yaml >"$OUT/flows.txt"

UDID=$UDID node e2e/ci/sim-helper.mjs >"$OUT/sim-helper.log" 2>&1 &
HELPER=$!

xcrun simctl spawn "$UDID" log stream --style compact \
  --predicate 'process == "Dev" OR process == "Staging" OR category == "pinningDb" OR ((process == "runningboardd" OR process == "SpringBoard") AND eventMessage CONTAINS "mobileagent")' >"$OUT/simulator.log" 2>&1 &
LOGS=$!

# A simulator that just booted can starve the runner for minutes, and the first flow then times out
for _ in {1..20}; do
  load=$(sysctl -n vm.loadavg | awk '{ print int($2) }')
  echo "load $load before the first flow"
  ((load < 12)) && break
  sleep 15
done

CODE=0
for flow in "${FLOWS[@]}"; do
  name=$(basename "$flow" .yaml)
  xcrun simctl io "$UDID" recordVideo --codec h264 --force "$OUT/recordings/$name.mp4" >/dev/null 2>&1 &
  RECORDER=$!

  passed=
  for attempt in 1 2 3; do
    perl -e 'alarm shift; exec @ARGV' 1500 maestro --device "$UDID" test \
      -e "DEBUG_LOGS=${DEBUG_LOGS:-false}" -e APP_A=io.2060.mobileagent.dev -e APP_B=io.2060.mobileagent.st \
      --format junit --output "$OUT/junit/$name.xml" \
      --debug-output "$OUT/maestro/$name" --test-output-dir "$OUT/maestro/$name" --flatten-debug-output "$flow" && passed=1 && break
    if (($? == 142)); then
      echo "$name ran past 25 minutes"
      CODE=1
      break
    fi
    # The XCUITest driver sometimes drops between flows or times out snapshotting the screen
    if ((attempt < 3)) && { [[ ! -s $OUT/junit/$name.xml ]] || grep -qE "unreachable while processing|Timed out snapshotting|XCTPerformOnMainRunLoop work timed out" "$OUT/maestro/$name/maestro.log" 2>/dev/null; }; then
      echo "the XCUITest driver dropped before $name, running it again"
      echo "$name" >>"$OUT/retried.txt"
      mkdir -p "$OUT/maestro/$name"
      mv "$OUT/junit/$name.xml" "$OUT/maestro/$name/" 2>/dev/null
      mv "$OUT/maestro/$name" "$OUT/maestro/$name.attempt$attempt"
      continue
    fi
    CODE=1
    break
  done

  grep -qE 'Tap on id: chat-.*-retry COMPLETED' "$OUT/maestro/$name/maestro.log" 2>/dev/null && echo "an upload failed in $name and the retry button was used"

  kill -INT "$RECORDER" 2>/dev/null
  wait "$RECORDER" 2>/dev/null
  mkdir -p "$OUT/app-logs/$name"
  for app in $APP_IDS; do
    data=$(xcrun simctl get_app_container "$UDID" "$app" data 2>/dev/null) || continue
    if [[ -d $data/Documents/hologramLogs ]]; then
      cp -R "$data/Documents/hologramLogs" "$OUT/app-logs/$name/$app"
      rm -rf "$data/Documents/hologramLogs"/*
    fi
  done
  [[ -n $passed && ${DEBUG_LOGS:-false} != true ]] && ! grep -qx "$name" "$OUT/retried.txt" 2>/dev/null && rm -rf "$OUT/recordings/$name.mp4" "$OUT/maestro/$name" "$OUT/app-logs/$name"
done

kill "$LOGS" "$HELPER" 2>/dev/null
grep -a 'Pinning database' "$OUT/simulator.log"
exit "$CODE"
