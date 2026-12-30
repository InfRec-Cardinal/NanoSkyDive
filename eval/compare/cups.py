"""Shared screen-only policy for Skydive-Arena A1, English, 1280 x 800.

Read the pearl under the raised cup. During each swap two places in the
row briefly lose their red cup bodies. Update the tracked place once per
such departure, then wait for the visible pick cue.
"""
import base64
import io
import json
import sys

import numpy as np
from PIL import Image


def centers(mask, min_span):
    hits = np.flatnonzero(mask)
    if not hits.size:
        return []
    runs = np.split(hits, np.flatnonzero(np.diff(hits) > 5) + 1)
    return [int((run[0] + run[-1]) / 2) for run in runs if run[-1] - run[0] >= min_span]


class Cups:
    def __init__(self):
        self.slots = []
        self.target = self.moving = None
        self.started = False

    def decide(self, jpeg):
        with Image.open(io.BytesIO(jpeg)) as img:
            img.draft("RGB", (640, 400))
            r, g, b = np.asarray(img).transpose(2, 0, 1)
        # All coordinates here are in the 640 x 400 preview.
        if not self.started:
            self.started = True
            if np.mean(r[287:302, 184:267] > 142) > .8:
                return dict(action="click", x=640, y=590)
        header = np.s_[36:58, 235:405]
        gold = (r[header] > 196) & (g[header] > 148) & (b[header] < 172)
        cyan = (r[header] < 179) & (g[header] > 165) & (b[header] > 185)
        white = (r[header] > 227) & (g[header] > 219) & (b[header] > 169)
        if gold.sum() > 110:
            pearl = (r[216:237] > 227) & (g[216:237] > 219) & (b[216:237] > 169)
            balls = centers(pearl.sum(0) >= 5, 9)
            if balls:
                bodies = (r[117:237] > 105) & (g[117:237] < 95) & (b[117:237] < 88)
                places = centers(bodies.sum(0) > 14, 19)
                if 3 <= len(places) <= 7:
                    self.slots = places
                    self.target = min(range(len(places)), key=lambda j: abs(places[j] - balls[0]))
                    self.moving = None
        elif cyan.sum() > 100 and self.target is not None:
            patch = np.s_[196:223, :]
            bodies = (r[patch] > 105) & (g[patch] < 95) & (b[patch] < 88)
            occupancy = [int(bodies[:, x-12:x+13].sum()) for x in self.slots]
            pair = tuple(i for i, area in enumerate(occupancy) if area < 490)
            if len(pair) == 2 and pair != self.moving:
                if self.target in pair:
                    self.target = sum(pair) - self.target
                self.moving = pair
            elif not pair:
                self.moving = None
        elif white.sum() > 110 and self.target is not None:
            x = self.slots[self.target]
            self.target = None
            return dict(action="click", x=2*x, y=420)
        return dict(action="wait")


if __name__ == "__main__":
    policy = Cups()
    for line in sys.stdin:
        message = json.loads(line)
        if message.get("n") == 1:
            policy = Cups()
        print(json.dumps(policy.decide(base64.b64decode(message["jpeg"]))), flush=True)
