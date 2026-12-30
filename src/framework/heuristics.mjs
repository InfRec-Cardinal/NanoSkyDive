import { isDeepStrictEqual } from "node:util";
import { validateAction } from "./actions.mjs";

function targetOf(observation, label) {
  const targets = observation.frame?.targets ?? observation.state?.targets ?? [];
  const matches = targets.filter(target => target.label === label);
  return matches.length === 1 ? matches[0] : null;
}

// Planner JSON describes a controller, never source code. An in-process
// planner can also supply a predicate and an action function closed over state.
function compile(spec, actions) {
  const { id, priority = 0, maxUses, when, action } = spec;
  if (typeof id !== "string" || !id.trim() || !Number.isFinite(priority)) throw Error("Expected a controller ID and numeric priority");
  if (maxUses != null && !(Number.isInteger(maxUses) && maxUses > 0)) throw Error("maxUses must be a positive integer");
  const local = typeof when === "function";
  const state = Object.entries(when?.state ?? {});
  if (!local && ((!when?.target && !when?.textIncludes && !state.length) ||
      Object.keys(when).some(key => !["target", "textIncludes", "state"].includes(key)))) {
    throw Error("A heuristic needs a target, textIncludes or state condition");
  }
  const dynamic = typeof action === "function";
  const point = when.target && ["click", "move"].includes(action?.name);
  // Check the action schema up front. Point coordinates come from each fresh frame.
  const command = dynamic ? action : validateAction(point ? {
    name: action.name, arguments: { ...action.arguments, x: 0, y: 0 },
  } : action, actions);
  const description = spec.description ?? JSON.stringify({ when: local ? "local predicate" : when,
    action: dynamic ? "local controller" : action, priority, maxUses });
  function matches(input) {
    if (!dynamic && !input.actions.some(a => a.name === command.name)) return false;
    if (local) return when(input) === true;
    const { observation } = input;
    const text = observation.state?.screenText ?? observation.frame?.text ?? observation.text ?? "";
    return (!when.textIncludes || text.includes(when.textIncludes)) &&
      state.every(([k, v]) => observation.state?.[k] === v) &&
      (!when.target || Boolean(targetOf(observation, when.target)));
  }
  const policy = {
    async decide(input) {
      // Routing can span a frame update. Never replay coordinates from the plan.
      if (!matches(input)) return { action: { name: "wait", arguments: {} } };
      if (dynamic) return { action: await command(input) };
      if (!point) return { action: command };
      const { x, y } = targetOf(input.observation, when.target);
      return { action: { name: command.name, arguments: { ...command.arguments, x, y } } };
    },
  };
  const definition = { when, action: command, priority, maxUses };
  return { id, kind: "heuristic", description, definition, priority, remaining: maxUses, matches, policy };
}

// One pool per episode. Apply deltas only between actions, in completion order.
// Candidate snapshots already handed to a planner stay unchanged.
export function createHeuristicPool(permanent, emit) {
  const active = new Map();
  const pending = [];
  let candidates = permanent;
  function refresh() {
    candidates = [...permanent, ...Array.from(active.values(), ({ id, kind, description }) => ({ id, kind, description }))];
  }
  function remove(id, reason) {
    if (active.delete(id)) emit("heuristic", "removed", { candidateId: id, reason });
  }
  function stage(change, planId, { step: sourceStep, actions }) {
    const { upsert = [], remove: removals = [] } = change;
    try {
      if (!Array.isArray(removals) || !Array.isArray(upsert)) throw Error("Expected arrays of controller edits");
      const compiled = upsert.map(spec => compile(spec, actions));
      const ids = [...removals, ...compiled.map(item => item.id)];
      if (new Set(ids).size !== ids.length || ids.some(id => permanent.some(c => c.id === id))) {
        throw Error("Controller edits require distinct IDs outside the permanent set");
      }
      // A planner may repeat a rule while its input is awaiting dispatch.
      // Only a changed definition invalidates that input and resets maxUses.
      const additions = compiled.filter(item => !isDeepStrictEqual(active.get(item.id)?.definition, item.definition));
      if (additions.length || removals.length) pending.push({ additions, removals, planId, sourceStep });
    } catch (error) {
      emit("heuristic", "rejected", { planId, sourceStep, error: error.message });
    }
  }
  function apply({ additions, removals, sourceStep, planId }, step, maxAge) {
    if (step - sourceStep > maxAge) {
      emit("heuristic", "stale", { planId, sourceStep });
      return;
    }
    for (const id of removals) remove(id, "planner");
    for (const item of additions) {
      const status = active.has(item.id) ? "updated" : "created";
      active.set(item.id, item);
      emit("heuristic", status, { candidateId: item.id, planId, sourceStep, description: item.description });
    }
    refresh();
  }
  return {
    get candidates() { return candidates; },
    get(id) { return active.get(id); },
    stage,
    // A driver may be awaiting I/O when S2 retires its controller. Let it
    // reject the obsolete command at the last reversible input boundary.
    retired(id, step, maxAge) {
      return pending.some(edit => step - edit.sourceStep <= maxAge &&
        (edit.removals.includes(id) || edit.additions.some(item => item.id === id)));
    },
    publish(step, maxAge) {
      while (pending.length) apply(pending.shift(), step, maxAge);
    },
    route(input, fallback) {
      let best;
      for (const item of active.values()) {
        if ((!best || item.priority > best.priority) && item.matches(input)) best = item;
      }
      if (best) return { candidateId: best.id, reason: "Matching heuristic", usedAdvice: false };
      const previous = permanent.some(c => c.id === input.previousCandidateId) ? input.previousCandidateId : null;
      return fallback({ ...input, candidates: permanent, previousCandidateId: previous });
    },
    committed(candidate) {
      if (active.get(candidate.id) !== candidate || candidate.remaining == null) return;
      if (--candidate.remaining === 0) {
        remove(candidate.id, "max_uses");
        refresh();
      }
    },
    close() {
      for (const id of active.keys()) remove(id, "episode_ended");
      pending.length = 0;
      candidates = permanent;
    },
  };
}
