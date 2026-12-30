"""A shared deterministic pixel policy for MiniWoB++ infrastructure trials.

The worker has no browser handle or seed. MiniWoB++'s observations occupy
160x210 CSS pixels with a 50px instruction strip above the active area.
"""
import base64
import io
import json
import re
import sys
import time

import numpy as np
from PIL import Image


def center(mask):
    y, x = np.nonzero(mask)
    if x.size:
        return int(np.median(x)), int(np.median(y))


def numbered_buttons(gray):
    # Detect the two same-size square outlines. A partial outline is expected
    # when two randomly placed buttons overlap. Avoid clicking the overlap.
    edge = (gray < 177).astype(int)
    rows = np.pad(edge.cumsum(axis=1), ((0, 0), (1, 0)))
    cols = np.pad(edge.cumsum(axis=0), ((1, 0), (0, 0)))
    rows = rows[:, 40:] - rows[:, :-40]
    cols = cols[40:] - cols[:-40]
    support = rows[39:] + rows[:-39] + cols[:, 39:] + cols[:, :-39]
    boxes = []
    for _ in range(2):
        y, x = np.unravel_index(support.argmax(), support.shape)
        if support[y, x] < 35:
            return []
        # T has a central vertical stroke in the first glyph, unlike O.
        first = gray[y+17:y+25, x+9:x+16] < 158
        contrast = first[:, 2:5].sum() - first[:, [0, 1, 5, 6]].sum()
        boxes.append((int(contrast), int(x), int(y)))
        support[max(0, y-4):y+5, max(0, x-4):x+5] = 0
    return sorted(boxes)


def choose(gray, task, goal, step):
    if task == 'chase-circle':
        return center(gray < 100)
    if task == 'click-test':
        return center(gray < 175)
    if task == 'click-dialog':
        # The first dark glyph on the title bar is the close icon.
        ink = gray < 151
        rows = np.where(ink.sum(axis=1) >= 3)[0]
        if rows.size:
            top = rows[0]
            point = center(ink[top:top+9])
            return point[0], point[1] + top - 1
    if task.startswith('focus-text'):
        borders = np.where((gray < 180).sum(axis=1) > 75)[0]
        index = re.search(r'(\d)(?:st|nd|rd)', goal)
        n = int(index[1]) - 1 if index else 0
        if len(borders) > n*2:
            top = borders[n*2]
            return int(np.median(np.where(gray[top] < 180))), int(top) + 9
    if task in ('click-button-sequence', 'click-test-2', 'click-test-transfer', 'button-delay'):
        boxes = numbered_buttons(gray)
        if boxes:
            idx = step if 'then' in goal else int('TWO' in goal)
            _, x, y = boxes[idx % 2]
            _, u, v = boxes[1 - idx % 2]
            # Select a visible section, even when the center is covered.
            if abs(x-u) < 40 and abs(y-v) < 40:
                if abs(x-u) > abs(y-v):
                    return (x+u)//2 + (40 if x > u else 0), y+20
                return x+20, (y+v)//2 + (40 if y > v else 0)
            return x+20, y+20


last_flash = first_click = 0.0


def policy(request):
    global last_flash, first_click
    task, goal = request['task'], request['goal']
    step = request.get('step', 0)
    with Image.open(io.BytesIO(base64.b64decode(request['jpeg']))) as im:
        area = im.crop((0, 50, 160, 210))
    now = time.monotonic()
    if task == 'simon-says':
        # Respond once per flash. Every lit button is a bright pastel color.
        rgb = np.asarray(area)
        lit = (rgb.min(axis=2) > 125) & (np.ptp(rgb, axis=2) > 45)
        point = center(lit) if lit.sum() > 1100 and now - last_flash > .35 else None
        if point:
            last_flash = now
    else:
        if task == 'button-delay':
            if step == 0:
                first_click = now
            elif now - first_click < int(re.search(r'wait (\d+)', goal)[1]):
                return {'action': 'wait'}
            else:
                step = 1
        point = choose(np.asarray(area.convert('L')), task, goal, step)
    if point is None:
        return {'action': 'wait'}
    return {'action': 'move' if task == 'chase-circle' else 'click',
            'x': int(point[0]), 'y': int(point[1])+50}


if __name__ == '__main__':
    Image.init()
    print(json.dumps({"type": "ready"}), flush=True)
    for line in sys.stdin:
        print(json.dumps(policy(json.loads(line))), flush=True)
