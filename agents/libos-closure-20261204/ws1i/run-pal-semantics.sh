#!/bin/bash
set -u
cd "$(dirname "$0")/../../.." || exit 1
out=agents/libos-closure-20261204/ws1i
artifact="$PWD/.tmp/ws1i-pal-final4/pkg/pal_browser_contract_bg.wasm"
playwright="$PWD/apps/web/node_modules/@playwright/test/index.mjs"
cases=(5 0 1 2 3 4 $(seq 20 51) 6 6 6 6 6 8 9 $(seq 53 66))
pids=()
for shard in 0 1 2 3; do
  ids=()
  for index in "${!cases[@]}"; do
    if (( index % 4 == shard )); then ids+=("${cases[index]}"); fi
  done
  first=$((shard * 2)); last=$((first + 1))
  taskset -c "$first,$last" node packages/libos/tests/pal-browser/run.mjs "$artifact" /snap/bin/chromium "$playwright" "${ids[@]}" > "$out/pal-semantics-shard-$shard.log" 2>&1 &
  pids+=("$!")
  printf 'shard=%s cpus=%s,%s pids=%s cases=%s\n' "$shard" "$first" "$last" "${pids[-1]}" "${ids[*]}" >> "$out/pal-semantics-plan.txt"
done
status=0
for shard in 0 1 2 3; do
  if wait "${pids[$shard]}"; then code=0; else code=$?; status=1; fi
  printf '%s\n' "$code" > "$out/pal-semantics-shard-$shard.exit"
done
printf '%s\n' "$status" > "$out/pal-semantics.exit"
exit "$status"
