"""Live microphone or paced WAV replay. Keep PCM flowing during ASR inference."""

import base64
import contextlib
import json
import platform
import queue
import sys
import threading
import time
import wave
from collections import deque
from pathlib import Path

RATE = 16_000
BLOCK = 320  # 20 ms
output_lock = threading.Lock()


def emit(event, **fields):
    with output_lock:
        print(json.dumps(dict(event=event, **fields)), file=sys.__stdout__, flush=True)


def blocks(options):
    if options.get("wav"):
        with wave.open(options["wav"], "rb") as wav:
            if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 1, 2):
                raise ValueError("Expected 16 kHz mono PCM16 WAV")
            emit("ready")
            deadline = time.monotonic()
            while data := wav.readframes(BLOCK):
                if options["realtime"]:
                    deadline += len(data) / (RATE * 2)
                    time.sleep(max(0, deadline - time.monotonic()))
                yield data
        return

    import sounddevice as sd
    with sd.RawInputStream(samplerate=RATE, blocksize=BLOCK, channels=1, dtype="int16") as mic:
        emit("ready")
        while True:
            data, _ = mic.read(BLOCK)
            yield bytes(data)


def load_recognizer(model, language):
    import numpy as np
    if platform.system() == "Darwin" and platform.machine() == "arm64":
        import mlx_whisper
        if "/" not in model and not Path(model).is_dir():
            model = "mlx-community/whisper-" + model

        def decode(samples):
            return mlx_whisper.transcribe(
                samples, path_or_hf_repo=model, language=language, temperature=0.0,
                condition_on_previous_text=False,
            )["text"]
    else:
        from faster_whisper import WhisperModel
        recognizer = WhisperModel(model, device="cpu", compute_type="int8")

        def decode(samples):
            segments, _ = recognizer.transcribe(
                samples, language=language, beam_size=1, temperature=0.0,
                condition_on_previous_text=False,
            )
            return "".join(segment.text for segment in segments)

    decode(np.zeros(RATE, dtype=np.float32))  # Load weights before opening the source.
    return lambda pcm: decode(np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768).strip()


def segment(options, jobs):
    """Detect speech on the capture thread, without waiting for a partial decode."""
    pre_roll = deque(maxlen=6)
    utterance = quiet = 0
    speech = []
    for data in blocks(options):
        emit("audio", pcm=base64.b64encode(data).decode())
        samples = memoryview(data).cast("h")
        active = sum(x * x for x in samples) >= len(samples) * options["threshold"] ** 2
        if not speech:
            if not active:
                pre_roll.append(data)
                continue
            utterance += 1
            emit("speech", utterance=utterance)
            speech.extend(pre_roll)
            pre_roll.clear()
        speech.append(data)
        quiet = 0 if active else quiet + 1
        if quiet >= 20 or len(speech) >= 500:  # 400 ms of quiet or a 10 s command
            jobs.put((utterance, b"".join(speech), True))
            speech.clear()
        elif len(speech) % 25 == 0 and jobs.empty():
            jobs.put((utterance, b"".join(speech), False))
    if speech:
        jobs.put((utterance, b"".join(speech), True))


def run(options):
    if not options["asr"]:
        for data in blocks(options):
            emit("audio", pcm=base64.b64encode(data).decode())
        return

    decode = load_recognizer(options["model"], options["language"])
    jobs = queue.SimpleQueue()

    def produce():
        try:
            segment(options, jobs)
        except Exception as exc:
            jobs.put(exc)
        finally:
            jobs.put(None)

    threading.Thread(target=produce, daemon=True).start()
    while (job := jobs.get()) is not None:
        if isinstance(job, Exception):
            raise job
        utterance, pcm, final = job
        if not final and not jobs.empty():
            continue  # A newer snapshot already supersedes this partial.
        text = decode(pcm)
        if text or final:
            emit("transcript", utterance=utterance, text=text, final=final)


if __name__ == "__main__":
    # Keep model-library progress output off the event stream.
    with contextlib.redirect_stdout(sys.stderr):
        run(json.loads(sys.argv[1]))
