"""Run from the repository root with the MLX Python and VLM_ROOT set.

    python eval/compare/vlm_suite.py --seeds 11 12 13

The benchmark runner inherits OUT_DIR and the rest of the caller's environment.
"""
import argparse
import asyncio
import base64
import io
import json
import os
from pathlib import Path
import sys
import tempfile

from PIL import Image

TASKS = ("click-test", "focus-text", "focus-text-2", "click-dialog",
         "click-test-2", "click-test-transfer", "click-button-sequence")
AGENTS = ("mini", "flash", "nano")
READY = b'{"type":"ready"}\n'


def warmup():
    buf = io.BytesIO()
    Image.new("RGB", (1280, 800), "white").save(buf, "JPEG", quality=80)
    return (json.dumps(dict(task="warmup", goal="Click the center of this image.",
                            n=0, step=0, jpeg=base64.b64encode(buf.getvalue()).decode()))
            + "\n").encode()


async def suite(args):
    model = await asyncio.create_subprocess_exec(
        sys.executable, "-B", Path(__file__).with_name("vlm.py"),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
    lock = asyncio.Lock()

    async def infer(message):
        model.stdin.write(message)
        await model.stdin.drain()
        response = await model.stdout.readline()
        if not response:
            raise RuntimeError("Vision worker exited during inference")
        return response

    async def session(reader, writer):
        # Drain any last in-flight prediction before the next episode is ready.
        async with lock:
            try:
                writer.write(READY)
                await writer.drain()
                while request := await reader.readline():
                    reply = await infer(request)
                    writer.write(reply)
                    await writer.drain()
            except (BrokenPipeError, ConnectionResetError):
                # The page can time out while a prediction is still running.
                pass
            finally:
                writer.close()

    try:
        if json.loads(await model.stdout.readline())["type"] != "ready":
            raise RuntimeError("Vision worker failed to start")
        await infer(warmup())
        with tempfile.TemporaryDirectory(prefix="vlm-") as tmp:
            path = str(Path(tmp) / "vision.sock")
            env = dict(os.environ, VISION_SOCKET=path)
            env.setdefault("OUT_DIR", "outputs/comparison-vlm")
            async with await asyncio.start_unix_server(session, path, limit=12 * 1024 * 1024):
                for index, seed in enumerate(args.seeds):
                    k = index % len(AGENTS)
                    for task in TASKS:
                        for agent in AGENTS[k:] + AGENTS[:k]:
                            child = await asyncio.create_subprocess_exec(
                                "node", args.runner, agent, task, str(seed), env=env)
                            if await child.wait():
                                raise RuntimeError(f"Runner failed for {agent} {task} {seed}")
    finally:
        model.stdin.close()
        await model.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seeds", nargs="+", type=int, default=[11, 12, 13])
    parser.add_argument("--runner", default="eval/compare/run.mjs")
    asyncio.run(suite(parser.parse_args()))
