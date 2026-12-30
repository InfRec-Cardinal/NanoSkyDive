"""Run the upstream MiniSkydive runtime over isolated benchmark frames and inputs.

Set MINISKYDIVE_ROOT to a MiniSkydive checkout. No local display or remote
model is opened. The host supplies a shared policy on original frame numbers.
"""
import asyncio
import base64
import json
import os
import sys
import tempfile
import time
import tomllib
from contextlib import redirect_stdout
from dataclasses import replace
from pathlib import Path

root = Path(os.environ["MINISKYDIVE_ROOT"])
sys.path.insert(0, str(root / "src"))
from skydive_agent.agent.runtime import SkyDiveRuntime
from skydive_agent.config import AppConfig
from skydive_agent.llm.client import LLMCallResult
from skydive_agent.types import ActionResult, ScreenFrame


def emit(kind, **fields):
    print(json.dumps(dict(type=kind, **fields)), file=sys.__stdout__, flush=True)


async def read():
    line = await asyncio.to_thread(sys.stdin.buffer.readline)
    return json.loads(line) if line else {"type": "stop"}


class Bridge:
    last_usage = {}
    last_ttft_ms = None

    def __init__(self):
        self.frame = None
        self.received = asyncio.Event()
        self.decisions = asyncio.Queue()
        self.receipts = asyncio.Queue()
        self.acted = 0

    def capture(self, seq):
        return replace(self.frame, seq=seq)

    async def fresh(self, seq):
        while True:
            self.received.clear()
            await self.received.wait()
            if self.frame_acted >= self.acted:
                return self.capture(seq)

    async def stream_fast_action(self, messages):
        # Use the source frame attached by Mini's memory, including its
        # chronological motion stack. The shared policy sees the original
        # pixels for that frame, without Mini's local pointer overlay.
        turns = self.runtime.memory._turns
        frame = next(turn.all_frames()[-1] for turn in reversed(turns) if turn.all_frames())
        self.n = frame.display_id
        t0 = time.perf_counter()
        emit("infer", n=self.n)
        reply = await self.decisions.get()
        self.last_ttft_ms = (time.perf_counter() - t0) * 1000
        assert reply["n"] == self.n
        action = reply["action"]
        if action in ("click", "move"):
            yield f'{action} {reply["x"]} {reply["y"]}\n'
        elif action == "press":
            yield f'press {reply["key"]}\n'
        elif action == "wait":
            yield "wait 50\n"
        else:
            raise ValueError(action)

    async def reflect_low_thinking(self, messages):
        # The host controls episode termination, including the time limit.
        return LLMCallResult(content=json.dumps(dict(
            task_completed=False, should_continue=True, next_action_plan="Continue watching the task."
        )))

    async def execute(self, cmd, frame):
        if cmd.verb in ("click", "move"):
            args = {"x": cmd.args["x"], "y": cmd.args["y"]}
        elif cmd.verb == "press":
            args = {"key": "+".join(cmd.args["keys"])}
        else:
            raise ValueError(cmd.raw)
        t0 = time.perf_counter()
        emit("act", n=self.n, action=cmd.verb, **args)
        ack = await self.receipts.get()
        assert ack["n"] == self.n
        self.acted = ack["acted"]
        return ActionResult(command=cmd, elapsed_ms=(time.perf_counter() - t0) * 1000)

    async def run(self, setup, runs_dir):
        cfg = AppConfig()
        with (root / "config.toml").open("rb") as src:
            config = tomllib.load(src)
        for key in ("fast_burst_max_steps", "post_action_settle_ms", "reflect_mode", "think_frame_interval_ms"):
            setattr(cfg.agent, key, config["agent"][key])
        cfg.agent.post_action_settle_ms = setup.get("settleMs", cfg.agent.post_action_settle_ms)
        cfg.agent.allow_slow_bash = False
        cfg.agent.max_steps_per_task = 100000
        cfg.agent.dry_run = False
        cfg.agent.watch_max_edge = max(setup["width"], setup["height"])
        cfg.asr.mode = "mock"
        cfg.vad.backend = "energy"
        cfg.context.runs_dir = runs_dir
        self.runtime = SkyDiveRuntime(cfg, llm=self, executor=self,
                                     frame_provider=self.capture, fresh_frame_provider=self.fresh)
        task = None
        emit("ready_frame")
        try:
            while True:
                msg = await read()
                if task and task.done():
                    raise RuntimeError((await task).get("error", "task ended early"))
                if msg["type"] == "stop":
                    break
                if msg["type"] == "frame":
                    previous = self.frame
                    self.frame = ScreenFrame(base64.b64decode(msg["jpeg"]), setup["width"], setup["height"],
                                             seq=msg["n"], display_id=msg["n"])
                    self.frame_acted = msg["acted"]
                    self.received.set()
                    if task is None:
                        task = asyncio.create_task(self.runtime.submit_text(setup["goal"]))
                    elif self.frame_acted >= self.acted and self.frame.jpeg_bytes != previous.jpeg_bytes:
                        # Push motion. A static screen still updates the pull provider.
                        self.runtime.push_live_stream_update(frame=self.frame)
                elif msg["type"] == "decision":
                    self.decisions.put_nowait(msg)
                elif msg["type"] == "receipt":
                    self.receipts.put_nowait(msg)
        finally:
            await self.runtime.aclose()
            if task:
                await asyncio.gather(task, return_exceptions=True)


async def main():
    emit("ready")
    setup = await read()
    if setup["type"] == "start":
        with tempfile.TemporaryDirectory(prefix="mini-arena-") as runs_dir:
            await Bridge().run(setup, runs_dir)


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        asyncio.run(main())
