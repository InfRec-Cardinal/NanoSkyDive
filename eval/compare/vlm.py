"""Local MiniWoB++ screenshot grounder. The same worker serves every contender.

Set VLM_ROOT to a local mlx-community/Qwen3-VL-2B-Instruct-4bit folder. The
default region is the documented 160 x 210 task canvas, with no browser DOM
access. Set VLM_FULL_SCREEN=1 to include all 1280 x 800 pixels instead.
"""
import base64
import io
import json
import os
import re
import sys
import time
from contextlib import redirect_stdout

os.environ["HF_HUB_OFFLINE"] = "1"
from PIL import Image
from mlx_vlm import apply_chat_template, generate, load

with redirect_stdout(sys.stderr):
    model, processor = load(os.environ["VLM_ROOT"])


def predict(request):
    view = Image.open(io.BytesIO(base64.b64decode(request["jpeg"]))).convert("RGB")
    if os.environ.get("VLM_FULL_SCREEN") != "1":
        view = view.crop((0, 0, 160, 210))
    w, h = view.size
    if w < 320:
        view = view.resize((w * 2, h * 2), Image.Resampling.BICUBIC)
    prompt = (
        "You are a GUI agent. Choose the center point of the next target in this screenshot. "
        "Use normalized coordinates from 0 to 1000 relative to the image. "
        "Reply only with a JSON pair [x, y].\n"
        f"Instruction: {request['goal']}"
    )
    prompt = apply_chat_template(processor, model.config, prompt, num_images=1)
    out = generate(model, processor, prompt, image=[view], temperature=0.0, max_tokens=24, verbose=False)
    print(f"grounding {request.get('n')} {out.text!r}", file=sys.stderr, flush=True)
    pair = (re.search(r'"x"\s*:\s*(\d+)\s*,\s*"y"\s*:\s*(\d+)', out.text)
            or re.search(r"[\[(]\s*(\d+)\s*,\s*(\d+)\s*[\])]", out.text))
    if not pair:
        return {"action": "wait"}
    x, y = map(int, pair.groups())
    if x > 1000 or y > 1000:
        return {"action": "wait"}
    return {"action": "click", "x": round((w - 1) * x / 1000), "y": round((h - 1) * y / 1000)}


print(json.dumps({"type": "ready"}), flush=True)
for line in sys.stdin:
    stamp = time.perf_counter()
    with redirect_stdout(sys.stderr):
        action = predict(json.loads(line))
    print(f"elapsed {time.perf_counter() - stamp:.3f}s", file=sys.stderr, flush=True)
    print(json.dumps(action), flush=True)
