"""Replay local spoken commands over all distinct tile arrangements."""

import argparse
import base64
import io
import wave
from itertools import permutations
from pathlib import Path

import torch
from PIL import Image, ImageDraw
from policy import POSITIONS, decode_action
from serve import DEFAULT, Session

SIZE = (640, 320)


def render(sites):
    image = Image.new("RGB", SIZE, "white")
    draw = ImageDraw.Draw(image)
    w, h = SIZE
    for index, colour in zip(sites, ("#f33", "#36f")):
        u, v = POSITIONS[index]
        x, y = int(u * w), int(v * h)
        draw.rectangle((x - w // 8, y - h // 8, x + w // 8, y + h // 8), fill=colour)
    buf = io.BytesIO()
    image.save(buf, "JPEG")
    return base64.b64encode(buf.getvalue()).decode()


def packet(at, frame, pcm=b"", previous=None, reset=False):
    return {
        "id": at,
        "atMs": at,
        "frame": frame,
        "pcm": base64.b64encode(pcm).decode(),
        "previous": previous,
        "reset": reset,
    }


def evaluate(session, files):
    layouts = {sites: render(sites) for sites in permutations(range(4), 2)}
    counts = {"silence": 0, "command": 0, "moved_without_ack": 0, "acknowledged": 0}
    for path in files:
        with wave.open(str(path)) as f:
            pcm = f.readframes(f.getnframes())
            end = round(1000 * f.getnframes() / f.getframerate())
        word = ["red", "blue"].index(path.stem.split("-")[-1])
        for sites, frame in layouts.items():
            # Voice, both tile positions and click history are independently varied.
            muted = session.predict(packet(0, frame, reset=True))
            counts["silence"] += muted["action"]["name"] == "wait"
            action = session.predict(packet(end, frame, pcm))["action"]
            counts["command"] += action == decode_action(sites[word] + 1, SIZE)
            swapped = layouts[sites[::-1]]
            retry = session.predict(packet(end + 100, swapped))["action"]
            counts["moved_without_ack"] += retry == decode_action(sites[1 - word] + 1, SIZE)
            after = session.predict(packet(end + 200, swapped, previous=retry))
            counts["acknowledged"] += after["action"]["name"] == "wait"
    return counts, len(files) * len(layouts)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("directory", type=Path)
    cli.add_argument("--checkpoint", type=Path, default=DEFAULT)
    args = cli.parse_args()
    torch.set_num_threads(1)
    files = sorted(args.directory.glob("*.wav"))
    if not files:
        cli.error("No WAV files found")
    results, total = evaluate(Session(args.checkpoint), files)
    for name, successes in results.items():
        print(f"{name}: {successes}/{total}")
