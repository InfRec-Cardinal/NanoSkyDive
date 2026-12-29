# Primary desktop driver

`createDesktopDriver()` controls the primary display through two Python processes. The first captures
JPEG frames with MSS and Pillow. The second sends input through pynput. Both use REA's existing
`LineWorker` transport. Frame capture continues while the input worker types.

The worker keeps the last raw frame and compares its bytes and dimensions before JPEG encoding. With identical pixels the worker sends new focus, pointer and monitor metadata and reuses the previous image. The Node driver keeps its wire encoding and decoded Buffer. Treat `frame.jpeg` as read-only. At 1920 × 1080 the raw frame takes about 7.9 MiB. Changing screens still need a full encode. Run `npm run bench:desktop` with the Python environment below to measure both cases on synthetic frames.

## Run

Use a desktop session with a visible display. This adapter targets macOS, Windows and Linux X11.
The host needs screen capture and input permissions. Native Wayland is outside this adapter's scope.
The adapter does not manage operating system permissions.

```sh
python3 -m venv .venv-desktop
export NANOSKYDIVE_PYTHON="$PWD/.venv-desktop/bin/python"
"$NANOSKYDIVE_PYTHON" -m pip install -r src/cua/desktop/requirements.txt
```

To add voice, install [the voice dependencies](cua-voice.md) in the same environment.
With a configured vision model and `REA_BASE_URL`, the following command acts on the **actual
desktop**. The selected inference endpoint receives screenshots of the primary display.
Use a disposable desktop for an initial run and keep unrelated windows off the display.

```sh
node scripts/nanoskydive.mjs --desktop --model "$VISION_MODEL" --goal "Move the pointer to the calculator icon"
```

## Action and interruption semantics

- The frame contains a JPEG sized to the primary display's coordinate system, its width and height,
  display origin, pointer position and foreground window ID. Desktop frames expose no DOM targets.
  On systems without a designated primary monitor, MSS selects the first monitor.
- `click` and `move` use frame-local pixels. The input worker adds the display origin. `type` uses
  the active keyboard layout. Character support depends on the OS and layout. `press` accepts keys
  and chords such as `Control+a` and `Meta+ArrowLeft`. `scroll` approximates pixel deltas with
  wheel steps (about 100 pixels per step, positive vertical values scroll down).
- The last cancellable point for a new goal is the write to the input worker's pipe. The queued
  request rechecks `canCommit()` and the abort signal immediately before that write. Once sent,
  a command can finish even if a new goal arrives. Keep text and chords short.
- The worker compares foreground window identity and pointer position again before sending input.
  A mismatch ends the current episode without issuing that action. A change within the same
  window or a pointer movement that returns to the same position can go undetected.
  This check does not monitor individual keystrokes or identify desktop widgets.
- A committed receipt reports that input was issued. Use the next frame to check the result.

Run `node --test test/cua-desktop.test.mjs` to exercise the transport, coordinate conversion,
focus changes, pointer takeover and cancellation using injected devices. The tests neither read
the real screen nor send operating system input. Live OS permissions and display behavior need a
separate hardware trial.
