"""Fit the grid policy from local speech clips or labelled, synchronized sessions."""

import argparse
import json
import wave
from pathlib import Path

import torch
from policy import SAMPLES, Policy, encode_action, spectrum, starts_session, unpack
from torch.nn import functional as F
from torch.nn.utils.rnn import pad_sequence

DEFAULT = Path(__file__).with_name("colors.pt")
TICKS = 10


def speech_bank(directory):
    """Precompute jittered, noisy 16 kHz examples for inexpensive CPU training."""
    bank, labels = [], []
    for path in sorted(directory.glob("*.wav")):
        with wave.open(str(path), "rb") as f:
            if (f.getframerate(), f.getnchannels(), f.getsampwidth()) != (16000, 1, 2):
                raise ValueError(f"{path}: expected 16 kHz mono PCM16")
            pcm = torch.frombuffer(bytearray(f.readframes(f.getnframes())), dtype=torch.int16)
        label = ["red", "blue"].index(path.stem.split("-")[-1])
        variants = []
        for shift in torch.randint(0, SAMPLES // 2, (16,)).tolist():
            variant = F.pad(pcm.float() / 32768, (shift, TICKS * SAMPLES))[: TICKS * SAMPLES]
            variants.append(
                variant * (0.2 + torch.rand(())) + 0.002 * torch.rand(()) * torch.randn_like(variant)
            )
        bank.append(spectrum(torch.stack(variants).view(-1, TICKS, SAMPLES)))
        labels.extend([label] * len(variants))
    return torch.cat(bank), torch.tensor(labels)


def synthesize(bank, batch):
    """Two utterances per trajectory. Move both targets and vary feedback delay."""
    clips, words = bank
    n = batch * 2
    ticks = torch.arange(TICKS).expand(n, -1)
    index = torch.randint(len(clips), (n,))
    age = ticks - torch.randint(0, 3, (n, 1))
    audible = (age >= 0) & (torch.rand(n, 1) >= 0.08)
    audio = clips[index[:, None], age.clamp_min(0)] * audible.unsqueeze(-1)
    # Exact centre-patch RGB values of two solid tiles on white, with colour jitter.
    sites = torch.rand(n, TICKS, 4).argsort(-1)
    colours = torch.tensor([[1.0, 0.2, 0.2], [0.2, 0.4, 1.0], [1.0, 1.0, 1.0], [1.0, 1.0, 1.0]])
    visible = torch.rand(n, TICKS) >= 0.1
    rgb = torch.where(visible[..., None, None], colours[sites], 1.0)
    rgb = (rgb + torch.randn_like(rgb) * 0.04).clamp(0, 1)
    target = (sites == words[index, None, None]).long().argmax(-1) + 1
    # Start after three input ticks, retry while unacknowledged. An acknowledged
    # click is a separate observation, never the ground truth of the same tick.
    acknowledgement = torch.randint(3, 10, (n, 1))
    previous = target.roll(1, dims=1) * (age == acknowledgement)
    previous *= audible & visible.roll(1, dims=1)
    desired = target * ((age >= 2) & audible & visible & (previous.cumsum(1) == 0))
    return tuple(x.flatten(0, 1).unflatten(0, (batch, -1)) for x in (audio, rgb, previous, desired))


def read_sessions(path):
    """Supervise packet ends only. Reset rows mark independent sessions."""
    episodes, rows = [], []
    last_ms = None
    for line in path.read_text().splitlines():
        row = json.loads(line)
        if rows and starts_session(row, last_ms):
            episodes.append(tuple(torch.cat(t) for t in zip(*rows)))
            rows = []
        last_ms = row["atMs"]
        features, size = unpack(row)
        labels = torch.full((len(features[0]),), -100)
        labels[-1] = encode_action(row["target"], size)
        rows.append((*features, labels))
    episodes.append(tuple(torch.cat(t) for t in zip(*rows)))
    return tuple(
        pad_sequence(t, batch_first=True, padding_value=-100 if i == 3 else 0)
        for i, t in enumerate(zip(*episodes))
    )


def fit(model, sample, steps):
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.005)
    for step in range(steps):
        audio, rgb, previous, labels = sample()
        logits, _ = model(audio, rgb, previous)
        loss = F.cross_entropy(logits.flatten(0, 1), labels.flatten())
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
        if step == 0 or (step + 1) % 100 == 0 or step + 1 == steps:
            valid = labels >= 0
            accuracy = (logits.argmax(-1)[valid] == labels[valid]).float().mean().item()
            print(f"step={step + 1} loss={loss.item():.4f} batch_accuracy={accuracy:.4f}", flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    data = cli.add_mutually_exclusive_group(required=True)
    data.add_argument("--speech", type=Path)
    data.add_argument("--sessions", type=Path)
    cli.add_argument("--steps", type=int, default=700)
    cli.add_argument("--output", type=Path, default=DEFAULT)
    cli.add_argument("--init", type=Path)
    args = cli.parse_args()
    torch.set_num_threads(1)
    torch.manual_seed(42)
    model = Policy()
    if args.init:
        model.load_state_dict(torch.load(args.init, map_location="cpu", weights_only=True))
    if args.speech:
        bank = speech_bank(args.speech)
        fit(model, lambda: synthesize(bank, 48), args.steps)
    else:
        batch = read_sessions(args.sessions)
        fit(model, lambda: batch, args.steps)
    torch.save(model.state_dict(), args.output)
