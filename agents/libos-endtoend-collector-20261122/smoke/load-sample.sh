#!/bin/bash
# 只读负载采样：uptime、Top15 进程、每个逻辑 CPU 的 5 秒差分忙闲（来自 /proc/stat）
S=$(mktemp -d "${SMOKE_TMP:-/tmp/x}/ls.XXXX" 2>/dev/null)
echo "== date"; date -Is
echo "== uptime"; uptime
echo "== ps top15 by pcpu"; ps -eo pid,pcpu,comm --sort=-pcpu | head -15
echo "== per-CPU busy over 5s (/proc/stat delta)"
awk '/^cpu[0-9]+ /' /proc/stat > "$S/a"; sleep 5; awk '/^cpu[0-9]+ /' /proc/stat > "$S/b"
awk 'NR==FNR{for(i=2;i<=NF;i++)a[$1,i]=$i;next}{t=0;d=0;for(i=2;i<=NF;i++){x=$i-a[$1,i];t+=x;if(i==5||i==6)d+=x}printf "%s busy=%.1f%%\n",$1,(t>0?(1-d/t)*100:0)}' "$S/a" "$S/b"
rm -rf "$S"
