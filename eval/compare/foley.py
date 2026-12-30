"""Foley probe for the visible 1280×800 English UI. Only frame timestamps and pixels."""
import base64
import io
import json
import sys
import numpy as np
from PIL import Image

recent = {}
waiting = 0
pads = 0

def detect(image, now):
    global waiting, pads
    # The player shows one green 'Play now' indicator per active cue.
    crop = np.asarray(image.crop((318, 155, 958, 219)), dtype=np.int16)
    r, g, b = crop.transpose(2, 0, 1)
    green = (g > 180) & (g > r + 25) & (b > 140)
    if green.sum() < 110:
        waiting = 0
        return
    # Count the visible pads from their gold top borders.
    edge = np.asarray(image.crop((80, 652, 1200, 656)))[:, :, 0].max(axis=0) > 80
    groups = np.split(np.flatnonzero(edge), np.flatnonzero(np.diff(np.flatnonzero(edge)) > 5) + 1)
    count = sum(len(group) > 45 for group in groups)
    if count in (3, 4, 5):
        pads = count
    if not pads:
        return
    if not waiting:
        waiting = now
    # Interpret the visible cat silhouette, pink mouth, falling shards and water.
    crop = np.asarray(image.crop((310, 260, 600, 585)), dtype=np.int16)
    r, g, b = crop.transpose(2, 0, 1)
    mouth = ((r > 184) & (r > g + 54) & (b > 79) & (g < b + 37))[134:286, 163:229]
    jump = ((r < 26) & (g < 21) & (b < 17))[40:203, 65:160]
    pieces = ((r > 116) & (g > 64) & (g < 150) & (b < 91) & (r > g+37) & (g > b+21))[198:315, 40:276]
    flash = (r[240:311, 48:180] > 162) & (g[240:311, 48:180] > 143)
    water = ((g > 65) & (b > 68) & (b > r-3))[316:, 30:230]
    bike = ((r < 44) & (g < 34) & (b < 28))[110:213, 103:]
    signs = [(3, mouth.sum() > 38), (1, jump.sum() > 1300),
             (2, pieces.sum() > 64 or flash.sum() > 1240), (5, water.sum() > 175),
             (4, bike.sum() > 2660 and now - waiting > .065)]
    for sound, present in signs:
        if sound <= pads and present and now - recent.get(sound, -10) > 1.35:
            recent[sound] = now
            waiting = 0
            return round(640 + (sound - (pads+1)/2)*183), 706

if __name__ == "__main__":
    for line in sys.stdin:
        data = json.loads(line)
        with Image.open(io.BytesIO(base64.b64decode(data['jpeg']))) as im:
            xy = detect(im, data["captureMs"] / 1000)
        print(json.dumps(dict(action="click", x=xy[0], y=xy[1]) if xy else dict(action="wait")), flush=True)
