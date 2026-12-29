"""A compact causal policy for the four-position speech-and-screen task."""

import base64
import io

import torch
from PIL import Image
from torch import nn
from torch.nn import functional as F

SAMPLES = 1600  # 100 ms at 16 kHz
POSITIONS = ((0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75))


def encode_action(action, size):
    if not action or action["name"] == "wait":
        return 0
    if action["name"] != "click":
        raise ValueError("Expected click or wait")
    x, y = action["arguments"]["x"], action["arguments"]["y"]
    return 1 + int(x >= size[0] / 2) + 2 * int(y >= size[1] / 2)


def decode_action(index, size):
    if index == 0:
        return {"name": "wait", "arguments": {}}
    u, v = POSITIONS[index - 1]
    return {"name": "click", "arguments": {"x": int(size[0] * u), "y": int(size[1] * v)}}


def screen(image):
    # The middle half of each quadrant is a patch. No colour labels or DOM input.
    rgb = image.convert("RGB").resize((8, 8), Image.Resampling.BOX)
    pixels = torch.frombuffer(bytearray(rgb.tobytes()), dtype=torch.uint8)
    cells = pixels.float().reshape(2, 4, 2, 4, 3)[:, 1:3, :, 1:3]
    return cells.mean((1, 3)).reshape(4, 3) / 255


def spectrum(waveform):
    """Per-tick log spectrum. Windows never cross tick boundaries."""
    windows = waveform.unfold(-1, 256, 128) * torch.hann_window(256, device=waveform.device)
    bands = torch.fft.rfft(windows).abs()[..., :96]
    return torch.log1p(8 * bands).unflatten(-1, (32, 3)).mean((-3, -1))


def starts_session(row, last_ms):
    return row.get("reset") or last_ms is None or row["atMs"] - last_ms > 2000


def unpack(row):
    """Split a single observed packet into causal ticks ending at its frame."""
    with Image.open(io.BytesIO(base64.b64decode(row["frame"]))) as image:
        rgb, size = screen(image), image.size
    data = bytearray(base64.b64decode(row.get("pcm", "")))
    samples = torch.frombuffer(data, dtype=torch.int16).float() / 32768 if data else torch.zeros(SAMPLES)
    ticks = F.pad(samples, (0, -len(samples) % SAMPLES)).reshape(-1, SAMPLES)
    history = torch.zeros(len(ticks), dtype=torch.long)
    history[0] = encode_action(row.get("previous"), size)
    return (spectrum(ticks), rgb.expand(len(ticks), 4, 3), history), size


class Policy(nn.Module):
    """One shared recurrent state combines sound, pixels and acknowledged actions."""

    def __init__(self):
        super().__init__()
        self.audio = nn.Sequential(nn.Linear(32, 32), nn.SiLU())
        self.visual = nn.Sequential(nn.Linear(3, 12), nn.SiLU())
        self.memory = nn.GRU(32 + 4 * 12 + 5, 48, batch_first=True)
        self.wait = nn.Linear(48, 1)
        self.click = nn.Sequential(nn.Linear(48 + 12, 32), nn.SiLU(), nn.Linear(32, 1))

    def forward(self, audio, rgb, previous, state=None):
        patches = self.visual(rgb)
        inputs = torch.cat([self.audio(audio), patches.flatten(-2), F.one_hot(previous, 5).float()], -1)
        context, state = self.memory(inputs, state)
        sites = torch.cat([context.unsqueeze(-2).expand(-1, -1, 4, -1), patches], -1)
        logits = torch.cat([self.wait(context), self.click(sites).squeeze(-1)], -1)
        return logits, state
