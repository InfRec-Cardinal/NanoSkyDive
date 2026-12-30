"""Summarize the MiniWoB++ JSON episodes produced by run.mjs.

All times are milliseconds from the start of the frame loop. Percentiles use
the same nearest-rank rule as run.mjs, pooled over individual observations.
"""
import argparse
import csv
import json
import math
from pathlib import Path
from statistics import fmean

REGISTERED = (
    "click-test", "focus-text", "focus-text-2", "click-dialog",
    "click-test-2", "click-test-transfer", "click-button-sequence",
)
TASKS = REGISTERED + ("button-delay", "simon-says", "chase-circle")


def percentiles(values):
    values = sorted(values)
    if not values:
        return None, None
    return tuple(round(values[math.ceil(p * len(values)) - 1], 2) for p in (0.5, 0.95))


def latency(records, action=None):
    return [t["receipt"] - t["capture"] for t in records
            if "receipt" in t and (action is None or t["action"] == action)]


def inference(records):
    # Count every completed visual decision, including wait.
    return [t["decided"] - t["infer"] for t in records if "decided" in t]


def episode(data):
    s, reward, times = data["summary"], data["score"], data["times"]
    receipts = [t["receipt"] for t in times if "receipt" in t]
    infer50, infer95 = percentiles(inference(times))
    return {
        "agent": s["agent"], "task": s["task"], "seed": s["seed"],
        "score": reward["score"], "raw": reward["raw"],
        "timedOut": int(reward.get("reason") == "timed out"), "frameMs": s["frameMs"],
        "frames": s["frames"], "decisions": s["decisions"], "actions": s["actions"],
        "p50": s["p50"], "p95": s["p95"], "elapsedMs": s["elapsedMs"],
        "firstReceiptMs": round(min(receipts), 2) if receipts else None,
        "inferP50Ms": infer50, "inferP95Ms": infer95,
    }


def pair(values):
    return "/".join(f"{x:.2f}" if x is not None else "-" for x in percentiles(values))


def report(agent, runs):
    def subset(tasks):
        return [r for r in runs if r["summary"]["task"] in tasks]

    def average(group, key):
        return fmean(r["score"][key] for r in group)

    print(f"\n{agent:<23} {'n':>4}  {'score':>8}  {'raw':>8}")
    for task in TASKS:
        group = subset((task,))
        if group:
            print(f"{task:<23} {len(group):>4}  {average(group, 'score'):8.5f}  {average(group, 'raw'):8.5f}")

    core = subset(REGISTERED)
    if core:
        wins = sum(r["score"]["raw"] == 1 for r in core)
        print(f"Registered   score {average(core, 'score'):.5f}   raw {average(core, 'raw'):.5f}   wins {wins}/{len(core)}")
    print("Pooled p50/p95 (ms)   click = clicks only   pointer = clicks + moves   infer = all completed decisions")
    groups = [("registered", core)] if len(core) != len(runs) and core else []
    for label, group in groups + [("all", runs)]:
        records = [t for r in group for t in r["times"]]
        clicks, pointer, infer = latency(records, "click"), latency(records), inference(records)
        elapsed = fmean(r["summary"]["elapsedMs"] for r in group)
        print(f"{label:<10}  n={len(group)}   score {average(group, 'score'):.5f}   raw {average(group, 'raw'):.5f}"
              f"   elapsed {elapsed:.2f} ms/episode   click[{len(clicks)}] {pair(clicks)}"
              f"   pointer[{len(pointer)}] {pair(pointer)}   infer[{len(infer)}] {pair(infer)}")

    if core:
        won = [r for r in core if r["score"]["raw"] == 1]
        timed_out = sum(r["score"].get("reason") == "timed out" for r in core)
        successful = [t for r in won for t in r["times"] if "receipt" in t]
        print(f"Registered timeouts {timed_out}   won clicks p50/p95 {pair(latency(successful, 'click'))} ms")
        overhead = [t["receipt"] - t["capture"] - (t["decided"] - t["infer"]) for t in successful]
        print(f"Won input latency excluding visual inference p50/p95 {pair(overhead)} ms")

    chase = subset(("chase-circle",))
    if chase:
        moves = latency((t for r in chase for t in r["times"]), "move")
        seconds = sum(r["summary"]["elapsedMs"] for r in chase) / 1000
        print(f"Chase   {len(moves)} moves / {seconds:.3f} s = {len(moves)/seconds:.2f} moves/s   move p50/p95 {pair(moves)} ms")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("csv", type=Path)
    args = parser.parse_args()
    agents = {}
    for path in sorted(args.directory.glob("*.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        summary = data.get("summary", {})
        if summary.get("task") in TASKS:
            agents.setdefault(summary["agent"], []).append(data)
    if not agents:
        parser.error("No MiniWoB++ episodes found")
    rows = []
    for agent, runs in agents.items():
        report(agent, runs)
        rows.extend(sorted(map(episode, runs), key=lambda r: (TASKS.index(r["task"]), str(r["seed"]))))
    with args.csv.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    main()
