"""Reduce the two browser exports to score and input timing, without game answers."""
import csv
import json
import sys
from pathlib import Path


def reduce_trial(trial):
    meta, score = trial["summary"], trial["score"]
    rounds = score["rounds"]
    assert score["mode"] == "ladder"
    row = dict(meta, uniqueFramesUsed=len({t["n"] for t in trial["times"]}))
    if meta["task"] == "cups":
        assert score["player"]["type"] == "agent" and len(rounds) == 10
        result = score["summary"]
        row.update(score=result["score"], hits=result["correct"], targets=10,
                   medianPickMs=result["medianRtMs"], flags=len(result["flags"]))
    else:
        assert score["role"] == "agent" and score["edition"] == "advanced"
        assert score["complete"] and score["valid"] == 5
        hits = [r["metrics"]["Hits"].split("/") for r in rounds]
        row.update(score=score["average"], hits=sum(int(h) for h, _ in hits),
                   targets=sum(int(n) for _, n in hits), passed=score["passed"],
                   extraPresses=sum(r["metrics"]["Extra presses"] for r in rounds))
        row.update({f"L{r['level']}": r["score"] for r in rounds})
    return row


if __name__ == "__main__":
    rows = [reduce_trial(json.loads(p.read_text())) for p in sorted(Path(sys.argv[1]).glob("*.json"))]
    with open(sys.argv[2], "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=dict.fromkeys(k for r in rows for k in r), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    for row in rows:
        print(row["agent"], row["task"], row["score"], f"{row['hits']}/{row['targets']}",
              row["p50"], row["p95"], "ms")
