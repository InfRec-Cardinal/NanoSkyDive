# Native audio, video and action policy

The bundled [colors.pt](colors.pt) model learns one small computer-use task. Say **red** or **blue** while two tiles move between four locations. The policy chooses whether to wait or click one of those locations. A pending command can track the tile after it moves. A delivered click tells the policy to stop retrying.

[policy.py](policy.py) computes log spectra from 16 kHz PCM and samples RGB patches from successive screen images. A causal GRU combines the audio, the four spatially ordered patches and a one-hot encoding of the last acknowledged action. An action head scores waiting and a shared head scores each click site. All 22,578 parameters train together on the next action. The network receives no transcript, target label, text prompt or DOM metadata.

The training task uses solid red (`#f33`) and blue (`#36f`) tiles on white. Each occupies a quarter of the screen width and height and is centred at 25% or 75% on each axis. The checkpoint only covers these colours, four click sites and waiting. It has no training for unrestricted desktop control, arbitrary language, real room noise or physical actuators. Other sounds can produce false clicks. Use the [local tile page](../examples/nanoskydive/colors.html) for experiments.

## Run

From the repository root, use the Node and Chromium setup in the [main README](../README.md). In a Python environment with PyTorch support, run

```sh
python -m pip install -r native/requirements.txt
export NANOSKYDIVE_PYTHON="$(command -v python)"
python -m unittest discover -s native -v
```

Generate a local WAV on macOS, then play it through the browser loop.

```sh
python native/make_speech.py native/.runtime/holdout --rates 187
npm run demo:native -- --wav native/.runtime/holdout/Samantha-187-blue.wav
```

On other systems, supply an isolated spoken colour as a mono 16 kHz PCM16 WAV. For microphone input, install `sounddevice` and use `npm run demo:native -- --mic --headed`. The native path skips ASR.

## Train and evaluate

```sh
python native/make_speech.py native/.runtime/train
python native/train.py --speech native/.runtime/train --output native/.runtime/new.pt
python native/evaluate.py native/.runtime/holdout --checkpoint native/.runtime/new.pt
```

The training script uses six local macOS voices at rates 145, 170 and 195. It adds gain, onset and noise variation, changes tile positions and visibility, and varies the delay before a click is acknowledged. WAV files stay local. Alternative 16 kHz mono PCM16 clips should end in `-red.wav` or `-blue.wav`. For a quick CPU training check, add `--steps 3`. The shipped checkpoint used 700 steps and seed 42.

Running `python native/evaluate.py native/.runtime/holdout` with the shipped checkpoint on the development Mac produced the following replay counts. Each of 12 speech clips was paired with all 12 ordered layouts. The held-out rate was 187. The voices also appeared in training.

| Observation | Expected action | Correct |
| --- | --- | ---: |
| Silent first frame | Wait | 144/144 |
| Spoken colour over JPEG | Click matching tile | 144/144 |
| Tiles exchanged before acknowledgment | Retry at the moved tile | 144/144 |
| Click acknowledged | Wait | 144/144 |

These are controlled packet replays. They measure a constrained policy with synthesized voices. They do not measure human speech recognition, browser latency or success on arbitrary websites.

## Stream contract

`python native/serve.py [--checkpoint PATH]` loads one CPU policy per session and emits `{"event":"ready"}`. Send newline-delimited JSON on stdin. Each packet returns one line with the same `id`, an `action` and its softmax `confidence`.

| Input field | Contents |
| --- | --- |
| `id`, `atMs` | Request ID and frame timestamp in milliseconds |
| `frame` | Base64 JPEG at the same pixel scale as the action coordinates |
| `pcm` | Base64 signed little-endian PCM16, mono 16 kHz, newly observed through this frame |
| `previous` | One delivered click on the next packet only, otherwise null |
| `reset` | True on a new goal to discard recurrent state |

Prefer one packet every 100 ms. The worker divides longer chunks into 100 ms ticks sharing the latest frame, pads the last partial tick with silence and returns only the final decision. Empty audio advances one silent tick. A gap over two seconds resets memory. Multiple commands inside a single packet can collapse into one decision.

For supervised fine-tuning, add `target` to every packet in a JSONL file. Both action fields accept `{"name":"wait","arguments":{}}` or `{"name":"click","arguments":{"x":160,"y":80}}`. Training quantizes coordinates to the corresponding quadrant and supervises the final tick of each packet. The small-session loader batches the whole file in memory.

```sh
python native/train.py --sessions native/.runtime/examples.jsonl --init native/colors.pt \
  --output native/.runtime/adapted.pt --steps 50
```
