#!/bin/bash
# Compare the original capture barrier with frame IDs on the same 80 ms feed.
set -eu
root=${OUT_DIR:-outputs/feedback}
for seed in 0 1 2; do
  pids=()
  for tagged in 0 1; do
    NANO_INPUT_IDS="$tagged" OUT_DIR="$root/$tagged" node eval/compare/run.mjs nano chase-circle "$seed" &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid"; done
done
for tagged in 0 1; do
  python3 eval/compare/summarize.py "$root/$tagged" "$root/feedback-$tagged.csv"
done
