#!/bin/bash
set -eu
for task in ${TASKS:-cups foley}; do
  pids=()
  for agent in mini flash nano; do
    node eval/compare/run.mjs "$agent" "$task" official &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid"; done
done
