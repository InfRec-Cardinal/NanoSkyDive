import { setImmediate as yieldTurn } from "node:timers/promises";
import { runAsyncEpisode } from "../framework/async-runtime.mjs";

const controls = [
  { name: "wait", description: "Observe again without an external action." },
  { name: "done", description: "Finish this goal after verifying its outcome." },
];

// Capture never waits on planning or dispatch. Keep one latest image and the audio
// since the previous read, so a slow controller skips images without replaying speech.
function startPerception(driver, intervalMs, emit, captureWhenIdle) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let started = 0, latest, failure, audio = [], audioBytes = 0;
  let changed = Promise.withResolvers();
  // One producer for both background sampling and post-input refreshes.
  // Requests arriving during a capture are coalesced into the *next* capture.
  let sampling = captureWhenIdle, requested = captureWhenIdle, wake;
  const running = (async () => {
    let due = 0;
    try {
      while (!signal.aborted) {
        if (!requested) {
          let timer;
          await new Promise(resolve => {
            wake = resolve;
            if (sampling) timer = setTimeout(resolve, Math.max(0, due - performance.now()));
          });
          clearTimeout(timer);
          wake = undefined;
        }
        // Let stop, speech and deadlines run even with synchronous drivers.
        if (requested) await yieldTurn();
        if (!sampling || signal.aborted) continue;
        requested = false;
        const sequence = ++started;
        const before = performance.now();
        due = before + intervalMs;
        const sample = await driver.capture({ signal });
        if (signal.aborted) break;
        latest = { ...sample, sequence, timestampMs: Date.now() };
        emit({ type: "frame", sequence, timestampMs: latest.timestampMs, captureMs: performance.now() - before });
        changed.resolve();
        changed = Promise.withResolvers();
      }
    } catch (error) {
      if (!signal.aborted) failure = error;
    } finally {
      changed.resolve();
    }
  })();
  function take(previous) {
    const chunks = previous?.pcm.length ? [previous.pcm] : [];
    while (audio.length && audio[0].atMs <= latest.timestampMs) {
      const { pcm } = audio.shift();
      chunks.push(pcm);
      audioBytes -= pcm.length;
    }
    return { ...latest, pcm: Buffer.concat(chunks) };
  }
  return {
    barrier(refresh) {
      if (refresh) {
        sampling = requested = true;
        wake?.();
      }
      return started;
    },
    push(pcm) {
      if (signal.aborted || !pcm.length) return;
      audio.push({ pcm, atMs: Date.now() });
      audioBytes += pcm.length;
      while (audioBytes > 16000 * 2 * 10 && audio.length > 1) audioBytes -= audio.shift().pcm.length;
    },
    pause() {
      audio = [];
      audioBytes = 0;
      if (!captureWhenIdle) {
        sampling = requested = false;
        wake?.();
      }
    },
    async read(after, request, inputId) {
      // A push stream may already be awaiting a frame when dispatch finishes.
      // Its source can identify the applied input at exposure time. Pull
      // drivers without that information still wait for a new capture.
      while (!latest || (inputId == null ? latest.sequence <= after : latest.appliedInputId !== inputId)) {
        request.throwIfAborted();
        signal.throwIfAborted();
        if (failure) throw failure;
        await changed.promise;
      }
      request.throwIfAborted();
      if (failure) throw failure;
      return take();
    },
    newer(frame) {
      if (latest.sequence > frame.sequence) return take(frame);
    },
    async close() { lifetime.abort(); wake?.(); await running; },
  };
}

/**
 * Anything Using Agent. A new goal starts a new REA episode against the same
 * sensors and actuator. Older promises can settle, but cannot publish into it.
 * Drivers must check canCommit synchronously at their last reversible boundary.
 */
export function createAuaSession({
  driver, system0, system1, system2, frameIntervalMs = 80,
  captureWhenIdle = false, captureOnAction = driver.captureOnAction ?? false,
  onEvent = () => {}, onTransition = () => {}, ...budgets
}) {
  let generation = 0, active, closed = false, writer = Promise.resolve();
  const receipts = [];
  const stream = startPerception(driver, frameIntervalMs, onEvent, captureWhenIdle);
  function stop(reason = "operator stopped") {
    if (!active) return;
    active.controller.abort(new Error(reason));
    active = undefined;
    stream.pause();
    onEvent({ type: "intent", status: "stopped", generation, reason });
  }

  function setGoal(instruction) {
    if (closed) throw new Error("session is closed");
    stop("superseded");
    const controller = new AbortController();
    const epoch = ++generation;
    const task = { instruction, generation: epoch };
    const emit = event => onEvent({ ...event, generation: epoch });
    const isCurrent = () => !closed && !controller.signal.aborted && generation === epoch;
    const describe = frame => {
      const state = frame.state ?? {};
      const { sequence, timestampMs, jpeg, url = state.url, width = state.width, height = state.height,
        targets = state.targets, focusedId = state.focusedId } = frame;
      // observation.text carries the goal. A frame without visible text is
      // empty, even if the instruction names the expected screen message.
      const screenText = frame.text ?? state.screenText ?? "";
      return {
        id: epoch + "/" + sequence, timestampMs, text: instruction, frame,
        state: { ...state, screenText, generation: epoch, url, width, height, targets, focusedId,
          recent: receipts.slice(-4) },
        images: jpeg ? [{ name: "screen", mimeType: "image/jpeg",
          data: frame.jpegBase64 ?? jpeg.toString("base64") }] : frame.images,
        actions: [...(frame.actions ?? driver.actions), ...controls],
      };
    };
    const observe = async (after, signal, inputId) => describe(await stream.read(after, signal, inputId));
    const environment = {
      id: driver.id ?? "aua",
      async reset({ signal }) {
        // Do not start a replacement from a pre-commit frame of the previous goal.
        await writer;
        signal.throwIfAborted();
        return { observation: await observe(stream.barrier(true), signal) };
      },
      latestObservation({ frame }) {
        const newer = stream.newer(frame);
        return newer && describe(newer);
      },
      async step(action, { observation, signal, retired }) {
        const { frame } = observation;
        const canCommit = () => isCurrent() && !signal.aborted && !retired?.();
        if (action.name === "done" && canCommit()) return { observation, terminated: true, success: true };
        let info = { committed: false, reason: "wait" };
        let after = frame.sequence;
        if (action.name !== "wait" && action.name !== "done") {
          const dispatch = async () => {
            if (!canCommit()) return { committed: false, reason: "superseded" };
            const result = await driver.dispatch(action, { frame, canCommit, signal });
            const receipt = { generation: epoch, frame: frame.sequence, action, ...result };
            receipts.push(receipt);
            if (receipts.length > 16) receipts.shift();
            emit({ type: "receipt", ...receipt });
            return result;
          };
          const writing = writer.then(dispatch);
          writer = writing.catch(() => {});
          info = await writing;
          signal.throwIfAborted();
          after = stream.barrier(captureOnAction);
        }
        const inputId = info.committed ? info.inputId : undefined;
        return { observation: await observe(after, signal, inputId), info,
          terminated: info.terminated, success: info.success };
      },
    };
    const run = { controller, generation: epoch, instruction };
    active = run;
    run.done = runAsyncEpisode({
      ...budgets, environment, system0, system1, system2, task, instruction,
      signal: controller.signal, onEvent: emit,
      onTransition: record => onTransition(record, task),
    }).finally(() => {
      if (active === run) {
        active = undefined;
        stream.pause();
      }
    });
    emit({ type: "intent", status: "started", instruction });
    return run.done;
  }

  return {
    setGoal, stop,
    audio(pcm) { if (active) stream.push(pcm); },
    get current() { return active?.instruction ?? null; },
    get receipts() { return [...receipts]; },
    async close() {
      if (closed) return;
      closed = true;
      const finishing = active?.done;
      stop("session closed");
      await Promise.all([finishing, writer, stream.close()]);
      await driver.close?.();
    },
  };
}
