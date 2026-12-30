"""FlashCUA Qwen session, token transport, RIL parser and ordered input queue.

A local pixel policy replaces inference. Screens and completed inputs pass via
JSONL to the isolated browser rather than via a desktop or a GPU server.
Set FLASHCUA_ROOT to a checkout containing live/. Python 3.11+, NumPy, Pillow.
"""
import asyncio
import base64
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(os.environ["FLASHCUA_ROOT"]) / "live"))
from backends import Delta
from desk import Actions
from ril import Reader, problem
from session import Frame, Session, now
import wire


def send(kind, **fields):
    print(json.dumps(dict(type=kind, **fields)), flush=True)


class Frames:
    """Lightweight placeholders for tokenizer and visual tokens as in CPU tests."""
    model = "qwen4"
    tokenizer = SimpleNamespace(encode=lambda text, **_: list(text.encode()))

    @staticmethod
    def tokens(w, h):
        return [1000] * 4


class BrowserHands(Actions):
    """Keep upstream point scaling, queue and click timing. Only replace OS I/O."""

    def _move(self, point):
        self.at = point

    def _button(self, button, down):
        # The browser bridge receives the entire click on release.
        pass

class LocalLink:
    def __init__(self, hands):
        self.hands = hands
        self.action = 0
        self.pending = {}

    @staticmethod
    def rtt():
        return 0.0

    def send(self, kind, payload):
        if kind != wire.TOKENS:
            return
        # Lossless in-process link. Earlier entries are retransmissions.
        action, frame, _, text = wire.parse_tokens(payload)[-1]
        if self.action != action:
            self.action = action
            self.reader = Reader()
            self.offset = 0
        steps = self.reader.feed(text[self.offset:])
        self.offset = len(text)
        for step in steps:
            if error := problem(step):
                raise ValueError(error)
            if step[1] in ("move", "click"):
                self.pending[frame] = action
            def done(_, verb=step[1], n=frame):
                if verb in ("move", "click"):
                    x, y = map(round, self.hands.at)
                    send("act", n=n, action=verb, x=x, y=y)
            self.hands.run(step, done)


class LocalSession(Session):
    def _receive(self):
        # Input is supplied on this session's event loop by serve().
        pass

    async def _request(self, ids, at, max_tokens):
        # Session.prepare also calls _request for one-token prefix prefills.
        # The local policy has no KV cache. A prefill must not consume a move.
        if max_tokens == 1:
            return
        frame = at[-1][1]
        send("infer", n=frame.n)
        reply = await self.replies.get()
        if reply["n"] != frame.n:
            raise ValueError("decision must match the requested frame")
        match reply["action"]:
            case "click" | "move":
                # Qwen's 720p profile has a 736-row coordinate grid.
                x = round(reply["x"] * self.units[0] / (frame.w - 1))
                y = round(reply["y"] * self.units[1] / (frame.h - 1))
                text = f'{reply["action"]}!{x},{y}»'
            case "wait":
                text = "noop!»"
            case other:
                raise ValueError(f"unsupported action {other}")
        # Qwen with effort off supplies the opening « in its prefix.
        for i in range(0, len(text), 3):
            chunk = text[i:i + 3]
            yield Delta(chunk, self.ctx.enc(chunk), i + 3 >= len(text), num_cached_tokens=0)


async def serve():
    stream = asyncio.StreamReader(limit=12 * 1024 * 1024)
    await asyncio.get_running_loop().connect_read_pipe(
        lambda: asyncio.StreamReaderProtocol(stream), sys.stdin.buffer)
    send("ready")
    start = json.loads(await stream.readline())
    w, h = start["width"], start["height"]
    hands = BrowserHands(SimpleNamespace(W=w, H=h, pointer=lambda: None))
    link = LocalLink(hands)
    # Match the official CPU harness's no-dump, no-prefetch options.
    options = dict(dump=False, prime=False, ahead=False, shrink_ahead=False,
                   small=[], sizes=[[w, h]], units=[w, h], effort="off")
    agent = LocalSession(None, link, Frames(), options)
    hands.units = agent.units
    agent.replies = asyncio.Queue()
    # Browser counts exclude waits. FlashCUA's action numbers include them.
    delivered = {0: 0}
    first = True
    try:
        async with asyncio.TaskGroup() as tasks:
            run = tasks.create_task(agent.run())
            send("ready_frame")
            while line := await stream.readline():
                msg = json.loads(line)
                match msg["type"]:
                    case "frame":
                        n, t = msg["n"], now()
                        image = base64.b64decode(msg["jpeg"])
                        frame = Frame(n, t, w, h, delivered[msg["acted"]], str(n), image, t)
                        agent._frame(frame, image)
                        if first:
                            agent._say(t, t, start["goal"])
                            first = False
                    case "decision":
                        agent.replies.put_nowait(msg)
                    case "receipt":
                        k = link.pending.pop(msg["n"])
                        delivered[msg["acted"]] = k
                        t = now()
                        agent._control(t, dict(did=k, done=t))
                    case "stop":
                        break
            run.cancel()
    finally:
        hands.close()


if __name__ == "__main__":
    asyncio.run(serve())
