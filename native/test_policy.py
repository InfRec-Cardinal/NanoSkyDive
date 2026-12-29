"""Run with python -m unittest discover -s native."""

import json
import sys
import tempfile
import unittest
import wave
from pathlib import Path

import torch
from evaluate import SIZE, packet, render
from make_speech import synthesize
from policy import Policy, decode_action
from serve import Session
from train import fit, read_sessions


class TestPolicy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        torch.set_num_threads(1)

    def test_incremental_inference_matches_causal_batch(self):
        torch.manual_seed(0)
        model = Policy()
        sequence = torch.rand(1, 6, 32), torch.rand(1, 6, 4, 3), torch.randint(5, (1, 6))
        batch, _ = model(*sequence)
        state, streamed = None, []
        for tick in range(6):
            logits, state = model(*(x[:, tick : tick + 1] for x in sequence), state)
            streamed.append(logits)
        torch.testing.assert_close(batch, torch.cat(streamed, dim=1))

    def test_train_from_unaligned_packet_lengths(self):
        frame = render((0, 2))
        rows = [packet(0, frame), packet(250, frame, bytes(8000)), packet(300, frame, reset=True)]
        for row in rows:
            row["target"] = decode_action(0, SIZE)
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "training.jsonl"
            path.write_text("\n".join(map(json.dumps, rows)))
            batch = read_sessions(path)
        self.assertEqual(batch[-1].tolist(), [[0, -100, -100, 0], [0, -100, -100, -100]])
        model = Policy()
        before = model.memory.weight_ih_l0.detach().clone()
        fit(model, lambda: batch, 2)
        self.assertFalse(torch.equal(before, model.memory.weight_ih_l0))

    def test_silent_screen(self):
        session = Session()
        self.assertEqual(session.predict(packet(0, render((1, 0))))["action"], decode_action(0, SIZE))

    @unittest.skipUnless(sys.platform == "darwin", "Uses macOS speech synthesis")
    def test_spoken_commands_and_receipts(self):
        session = Session()
        with tempfile.TemporaryDirectory() as temp:
            for word, expected in (("red", 2), ("blue", 4)):
                path = synthesize(Path(temp), "Samantha", 187, word)
                with wave.open(str(path)) as wav:
                    pcm = wav.readframes(wav.getnframes())
                reply = session.predict(packet(400, render((1, 3)), pcm, reset=True))
                self.assertEqual(reply["action"], decode_action(expected, SIZE))
                retry = session.predict(packet(500, render((3, 1))))
                self.assertEqual(retry["action"], decode_action(6 - expected, SIZE))
                after = session.predict(packet(600, render((3, 1)), previous=retry["action"]))
                self.assertEqual(after["action"], decode_action(0, SIZE))

    @unittest.skipUnless(sys.platform == "darwin", "Uses macOS speech synthesis")
    def test_streamed_speech_and_reset(self):
        with tempfile.TemporaryDirectory() as temp:
            path = synthesize(Path(temp), "Samantha", 170, "red")
            with wave.open(str(path)) as wav:
                pcm = wav.readframes(wav.getnframes())
        session, frame = Session(), render((0, 2))
        for i in range(0, len(pcm), 3200):
            action = session.predict(packet(i // 32, frame, pcm[i : i + 3200]))["action"]
        self.assertEqual(action, decode_action(1, SIZE))
        self.assertEqual(session.predict(packet(400, frame, reset=True))["action"], decode_action(0, SIZE))


if __name__ == "__main__":
    unittest.main()
