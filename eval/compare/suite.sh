#!/bin/bash
# Run each task in isolated processes, rotating the launch order across seeds.
set -eu
for seed in 0 1 2; do
  case "$seed" in
    0) agents="mini flash nano" ;;
    1) agents="flash nano mini" ;;
    2) agents="nano mini flash" ;;
  esac
  for task in click-test focus-text focus-text-2 click-dialog click-test-2 click-test-transfer click-button-sequence button-delay simon-says chase-circle; do
    pids=()
    for agent in $agents; do
      node eval/compare/run.mjs "$agent" "$task" "$seed" &
      pids+=($!)
    done
    for pid in "${pids[@]}"; do wait "$pid"; done
  done
done
