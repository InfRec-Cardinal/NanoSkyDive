"""One process per stream. stdin/stdout each carry one JSON object per line."""

import argparse
import json
import sys
from pathlib import Path

import torch
from policy import Policy, decode_action, starts_session, unpack

DEFAULT = Path(__file__).with_name("colors.pt")


class Session:
    def __init__(self, checkpoint=DEFAULT):
        self.model = Policy()
        self.model.load_state_dict(torch.load(checkpoint, map_location="cpu", weights_only=True))
        self.model.eval()
        self.last_ms = self.state = None

    @torch.inference_mode()
    def predict(self, row):
        features, size = unpack(row)
        now = row["atMs"]
        if starts_session(row, self.last_ms):
            self.state = None
        logits, self.state = self.model(*(x.unsqueeze(0) for x in features), self.state)
        self.last_ms = now
        score, index = logits[0, -1].softmax(-1).max(0)
        return {"id": row["id"], "action": decode_action(index.item(), size), "confidence": score.item()}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--checkpoint", type=Path, default=DEFAULT)
    args = cli.parse_args()
    torch.set_num_threads(1)
    session = Session(args.checkpoint)
    print(json.dumps({"event": "ready"}), flush=True)
    for line in sys.stdin:
        print(json.dumps(session.predict(json.loads(line))), flush=True)
