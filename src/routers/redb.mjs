import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LineWorker, codeWorkerEnv } from "../workers.mjs";

const script = fileURLToPath(new URL("./redb_worker.py", import.meta.url));

// Each key is a real S0 ID. Values belong to the fixed vocabulary of the
// checkpoint. Never use a model name returned by the worker as an endpoint.
export function redBRoute({ models, rank, refreshSteps = 8, onRanking = () => {} }) {
  const entries = Object.entries(models);
  if (!entries.length || new Set(Object.values(models)).size !== entries.length) {
    throw new Error("Map each RedB candidate to a distinct backend label");
  }
  let active;
  return async function route(input) {
    const { step, signal, candidates, observation, advice, instruction } = input;
    signal.throwIfAborted();
    const eligible = entries.filter(([id]) => candidates.some(c => c.id === id));
    if (!eligible.length) throw new Error("No eligible RedB controller");
    const labels = eligible.map(([, label]) => label);
    // Reset on every episode, including repeated text and counter resets.
    if (step === 0 || !active || active.instruction !== instruction || active.labels.join() !== labels.join()) {
      active?.controller.abort();
      active = { labels, instruction, controller: new AbortController() };
    }
    const state = active;
    if (state.failure) throw state.failure;
    const score = async () => {
      const frame = observation.images?.[0]?.data;
      const packet = {
        task_text: instruction,
        candidate_models: labels,
        state_text: {
          screen: observation.state?.screenText?.slice(0, 1600),
          observation: observation.text === instruction ? undefined : observation.text,
          previous: input.history?.at(-1)?.action,
          feedback: input.feedback,
          guidance: advice?.directive,
        },
        output_contract: { actions: input.actions.map(action => action.name), format: "one action with arguments" },
      };
      // A wait loop can revisit an identical screen. Compare every wire field,
      // keeping the base64 image separate to avoid serialising it a second time.
      const context = JSON.stringify(packet);
      state.checkedStep = step;
      if (state.last && state.frame === frame && state.context === context) return;
      const scoring = AbortSignal.any([signal, state.controller.signal]);
      const result = await rank({ ...packet, frame }, scoring);
      scoring.throwIfAborted();
      if (result.error) throw new Error(result.error);
      const selected = eligible.find(([, label]) => label === result.selected_model);
      if (!selected) throw new Error("RedB returned an ineligible backend");
      state.frame = frame;
      state.context = context;
      state.last = { candidateId: selected[0], model: selected[1], scores: result.scores, sourceStep: step };
      onRanking(state.last);
    };
    // Pay the first ranking once. Keep the fast controller running while
    // refreshing on newer evidence, with at most one refresh in flight.
    if (!state.last) await score();
    else if (!state.pending && step - state.checkedStep >= refreshSteps) {
      state.pending = score().catch(error => { state.failure = error; }).finally(() => { state.pending = null; });
    }
    signal.throwIfAborted();
    const { candidateId, model, scores, sourceStep } = state.last;
    return { candidateId, reason: "RedB selected " + model, scores, sourceStep,
      usedAdvice: candidateId === advice?.candidateId };
  };
}

export async function createRedBRouter({
  root = process.env.REDB_ROOT ?? process.env.REDBIRD_ROOT,
  python = process.env.REDB_PYTHON ?? process.env.REDBIRD_PYTHON ?? "python3",
  device = process.env.REDB_DEVICE ?? process.env.REDBIRD_DEVICE,
  models, refreshSteps, onRanking,
} = {}, { baseDir = process.cwd() } = {}) {
  if (!root) throw new Error("Set REDB_ROOT or supply the RedB release directory");
  const args = ["-u", script, resolve(baseDir, root)];
  if (device) args.push(device);
  const worker = new LineWorker("RedB", python, args, {
    env: { ...codeWorkerEnv(), HF_HUB_OFFLINE: "1", HF_HUB_DISABLE_PROGRESS_BARS: "1" },
    autoRestart: false, readyTimeoutMs: 120000,
  });
  try {
    const ready = await worker.ready;
    if (!ready) throw new Error("RedB did not load. Check the release folder and REDB_PYTHON.");
    for (const label of Object.values(models)) {
      if (!ready.models.includes(label)) throw new Error("Unknown RedB label: " + label);
    }
    const rank = (request, cancelSignal) => worker.request(request, 60000, { cancelSignal });
    const route = redBRoute({ models, rank, refreshSteps, onRanking });
    return { route, close: () => worker.stop() };
  } catch (error) {
    worker.stop();
    throw error;
  }
}

export default createRedBRouter;
