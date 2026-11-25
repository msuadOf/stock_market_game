#!/bin/sh
set -eu
printf '%s\n' "$$" > "$LIBOS_STEP0_CHROMIUM_PID"
printf '%s\0' "$LIBOS_STEP0_CHROMIUM" "$@" > "$LIBOS_STEP0_CHROMIUM_ARGV"
exec taskset -c "$LIBOS_STEP0_CPU_SET" "$LIBOS_STEP0_CHROMIUM" "$@"
