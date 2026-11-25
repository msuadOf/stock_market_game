#!/bin/bash
# 只读进程树采样：每 5 秒读取 /proc/<pid>/stat 的 utime、stime（tick）、num_threads、最后运行 CPU
while :; do
  ts=$(date +%s.%N)
  for p in $(pgrep -f 'libos-collect-end-to-end.mjs|target/release/server|chrome-linux64/chrome'); do
    awk -v ts="$ts" -v p="$p" '{ sub(/.*\) /,""); print ts, p, $12, $13, $18, $37 }' /proc/$p/stat 2>/dev/null
  done
  sleep 5
done
