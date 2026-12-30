"""Export measured action times. Retain the original frame and episode association."""
import csv
import json
import sys
from pathlib import Path

FIELDS = ["capture", "ready", "infer", "decided", "sent", "receipt"]


def export(folder, output):
    with open(output, "w", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(["agent", "task", "seed", "frame", "action", *FIELDS])
        for path in sorted(folder.glob("*.json")):
            data = json.loads(path.read_text())
            s = data["summary"]
            for event in data["times"]:
                if "receipt" in event:
                    writer.writerow([s["agent"], s["task"], s["seed"], event["n"], event["action"],
                                     *(round(event[k], 6) for k in FIELDS)])


if __name__ == "__main__":
    export(Path(sys.argv[1]), sys.argv[2])
