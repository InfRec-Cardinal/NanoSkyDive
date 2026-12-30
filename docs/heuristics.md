# Dynamic heuristic controllers

The background planner can turn a repeated task into a small, executable controller. The controller reads current observations and proposes one action at a time. While that controller runs locally, the planner can work on the next phase.

[Run the example](../examples/nanoskydive/heuristics.mjs) · [Runtime](../src/framework/heuristics.mjs) · [Lifecycle tests](../test/aua-heuristics.test.mjs)

## Try it offline

Complete the [local setup](../README.md#run-locally) and run `npm run demo:heuristics`. The same planner handles two interfaces to a simulated arm. It first sees text and button labels on a Chromium page, then works directly with robot state and commands. The browser run has no simulator access during decision making.

| Observation | S2 edits the active rules | S1 selects | S0 sends |
| --- | --- | --- | --- |
| Arm at B, block at A, gripper open | Create `approach` and `grip` | `approach` | Move to A |
| Arm and block at A | Keep running during planning | `grip` | Grip |
| Holding the block | Retire pickup rules and add `carry` and `release` | `carry` | Move to C |
| Holding the block at C | Keep running during planning | `release` | Release |
| Block at C, gripper open | Retire delivery rules and add `verify` | `verify` | Finish the goal |

The example checks four committed inputs and the final simulator state on each path. A local S2 function simulates 60 ms of planning latency. The demonstration needs no weights or hardware. The [browser illustration](https://infrec-cardinal.github.io/NanoSkyDive/) separately demonstrates changing a goal with scripted motion.

## Chat planner

Use a deployed vision controller and a planner with structured JSON output. Set `REA_BASE_URL` and, if required by the server, `REA_API_KEY`.

```sh
node scripts/nanoskydive.mjs --heuristics --model "$FAST_MODEL" \
  --planner "$PLANNER_MODEL" --goal "Select Red then Blue" --profile
```

On the CLI the flag turns on both sides of the protocol. When wiring the SDK yourself, enable the option on both the session and the planner. In a REA async or sync configuration set `systems.heuristics` to `true`. The separate routed judge mode has no background planner.

```js
import { createAuaSession, createChatThinker } from "nanoskydive";

// The caller supplies a driver, a permanent vision policy and chat options.
const session = createAuaSession({
  driver,
  heuristics: true,
  system0: [{ id: "vision", policy: visionPolicy }],
  system2: createChatThinker({ ...plannerOptions, mode: "json", heuristics: true }),
  onEvent(event) {
    if (event.type === "heuristic") console.log(event.status, event.candidateId, event.error);
  },
});
try {
  await session.setGoal("Select Red then Blue");
} finally {
  await session.close();
}
```

S2 sees the current observation, available action schemas, controller descriptions, recent selected IDs and execution feedback. It can recommend a permanent controller or request edits through `update_heuristics`. A chat planner returns data. The runtime interprets the conditions locally and never evaluates model text as source code.

## Describe a controller

An in-process `system2.think(input)` can return the following object. The same inner edit object is the argument to the chat planner's `update_heuristics` action.

```js
return {
  heuristics: {
    remove: ["open-form"],
    upsert: [{
      id: "submit",
      when: { textIncludes: "Ready to submit", target: "Submit" },
      action: { name: "click", arguments: {} },
      priority: 5,
      maxUses: 1,
    }],
  },
};
```

- `id` identifies a rule within the current goal. Upserting the same ID replaces its conditions, action and use budget. A batch cannot edit a permanent slot or use an ID twice.
- `when` requires at least one condition. All supplied conditions must match. `state` tests top-level fields by exact value, `textIncludes` tests visible text and `target` requires one visible control with the exact label. A desktop feed without labels should use conditions on available state or text.
- For a target-bound `click` or `move`, use empty arguments. The controller resolves coordinates from the latest frame. Other actions use the driver's existing schema.
- Higher `priority` wins, with zero as the default and insertion order breaking ties. Without a match, S1 passes only permanent candidates to the existing router. [RedB](redb.md) can rank compatible model backends there. A model label is never assigned to an ad hoc rule.
- `maxUses` is optional. Only a committed action consumes a use in AUA. A regular REA environment acknowledges a step by returning its transition unless it explicitly reports `committed: false`.

### Programmatic policies

A local S2 can generate a controller from measurements and close over task-specific parameters. For example, a robot driver could expose a scalar `offset` in its state and an action `adjust` with a `delta` argument. The following rule recomputes its output every time it is selected.

```js
function correction(gain, tolerance) {
  return {
    id: "center",
    description: "Reduce the measured offset until the object is centered",
    when: ({ observation }) => Math.abs(observation.state.offset) > tolerance,
    action: ({ observation }) => ({
      name: "adjust",
      arguments: { delta: -gain * observation.state.offset },
    }),
  };
}
```

The planner can return `{ heuristics: { upsert: [correction(gain, tolerance)] } }` after estimating a gain, then send a replacement if feedback indicates overshoot. Predicates are synchronous and side-effect free. An action function may be async and receives the decision's abort signal. Only the driver commits inputs.

## Timing and retirement

A new goal starts with the permanent S0 set. Each accepted edit is applied as a batch before the next routing decision. A busy planner gets a fresh snapshot after publication. Until then the fast loop can keep using the current rules. The initial planner call in async mode runs in parallel with the permanent controller.

A pending removal or replacement also invalidates the old rule at the AUA driver's final `canCommit()` check. It cannot undo an input that has already reached the device. An edit older than `maxAdviceAgeSteps` is discarded. Changing or stopping the goal drops the entire dynamic set and prevents late results from repopulating it.

Listen for `heuristic.created`, `updated`, `removed`, `rejected` and `stale` via the event's separate `type` and `status` fields. The summary records their counts under `asyncMetrics.eventCounts`. Routing and action events carry the candidate ID. The pool is scoped to the episode. Cross-task learning and automatic storage of generated rules are outside this feature.
