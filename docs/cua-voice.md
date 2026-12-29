# Live voice and WAV replay

`startVoice` streams 16 kHz mono PCM16 little-endian blocks to the agent. The input is a WAV file when
`wav` is supplied, or the default microphone otherwise. A separate capture thread keeps audio and speech
onsets moving while the recognizer decodes earlier samples. The browser and the REA scheduler run in Node.

## Setup

WAV replay with `asr: false` needs only Python 3.10+ and Node. Microphone capture uses
`sounddevice` and requires access to a 16 kHz input device. Install PortAudio on Linux if missing.
For local ASR, install the voice dependencies in a Python environment.

```sh
python3 -m venv .venv-voice
export NANOSKYDIVE_PYTHON="$PWD/.venv-voice/bin/python"
"$NANOSKYDIVE_PYTHON" -m pip install -r src/cua/voice/requirements.txt
```

The default recognizer uses MLX Whisper on Apple Silicon and faster-whisper on other platforms (CPU,
int8). It defaults to multilingual `tiny` and Chinese (`language: "zh"`). Use `language: "en"` for English.
The first use of a model name may download public weights. For offline operation, set `model` to a local
MLX or CTranslate2 model directory, respectively. Recognition and audio processing run locally.
The source opens after model warmup. An application can run its other tasks while awaiting startup.

## Reproduce an interruption without a microphone

On macOS, synthesize two commands to a file. On other systems, supply your own mono 16 kHz PCM16 WAV.

```sh
say -v Tingting -r 160 -o /tmp/change.aiff '向左移动。[[slnc 1200]] 现在向右移动。'
ffmpeg -i /tmp/change.aiff -ar 16000 -ac 1 -c:a pcm_s16le /tmp/change.wav
```

From the repository root, run the following probe. Set `ASR_MODEL` to a local directory when offline.
The probe prints recognition events and does not send commands to a driver.

```sh
node --input-type=module <<'JS'
import { startVoice } from "./src/cua/voice.mjs";
let current = 0, blocks = 0;
const voice = await startVoice({
  wav: "/tmp/change.wav",
  model: process.env.ASR_MODEL,
  onAudio() { blocks++; },
  onSpeechStart({ utterance }) {
    current = utterance;
    console.log("speech", current, blocks);
  },
  onTranscript({ utterance, text, final }) {
    console.log(utterance, final ? "final" : "partial", text,
                utterance === current ? "current" : "superseded", blocks);
  },
});
await voice.done;
JS
```

## Integrating with a session

- Pass `onAudio: session.audio` and `asr: false` for direct PCM input to the native policy. This disables
  recognition and speech events. WAV playback is paced by default. Set `realtime: false` for batch replay.
- With ASR enabled, `onSpeechStart({utterance})` fires when the RMS level crosses `threshold` (default
  350 in signed PCM16 units). Use this callback to invalidate pending actions immediately. Background
  noise can trigger this simple detector, so adjust the threshold to your input.
- Each partial replaces the current utterance's preceding text. Whisper re-decodes a growing window
  approximately every 500 ms, skipping pending partials if inference falls behind. A 400 ms pause,
  10 seconds of input, or EOF closes the segment. A final event may have empty text. The recognizer
  can mishear incomplete phrases.
- A new onset can arrive before the preceding final. Compare each event's `utterance` with the most
  recent onset before changing the active goal. A late transcript must never restart an earlier task.
- `await voice.done` waits for EOF and final decoding. `await voice.close()` stops capture and pending
  decoding immediately. Startup errors reject `startVoice`. Runtime errors reject `done` and are
  reported through the optional `onError` callback.

Run `node --test test/cua-voice.test.mjs` for deterministic tests of the PCM stream, cancellation,
format checking and overlapped recognition without a microphone or model downloads.
