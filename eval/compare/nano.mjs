// Same external frame and pointer interfaces as the two upstream workers.
import { createInterface } from "node:readline";
import { createAuaSession } from "../../src/aua/session.mjs";
import { browserActions } from "../../src/cua/actions.mjs";

const send = packet => console.log(JSON.stringify(packet));
let nextFrame = Promise.withResolvers(), latest, last = 0, acted = 0, pending, session;
const tagged = process.env.NANO_INPUT_IDS === "1";
const driver = {
  actions: browserActions,
  async capture() {
    while (!latest || latest.n <= last || latest.acted < acted) await nextFrame.promise;
    last = latest.n;
    return { n: last, appliedInputId: latest.acted, images: [{ name: "screen", mimeType: "image/jpeg", data: latest.jpeg }] };
  },
  async dispatch(action, { canCommit, frame }) {
    if (!canCommit()) return { committed: false };
    pending = Promise.withResolvers();
    send({ type: "act", n: frame.n, action: action.name, ...action.arguments });
    acted = (await pending.promise).acted;
    return { committed: true, inputId: tagged ? acted : undefined };
  },
};
const policy = {
  async decide({ observation }) {
    pending = Promise.withResolvers();
    send({ type: "infer", n: observation.frame.n });
    const { action, x, y } = await pending.promise;
    return { action: { name: action, arguments: action === "wait" ? {} : { x, y } } };
  },
};
send({ type: "ready" });
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.type === "start") {
    session = createAuaSession({ driver, frameIntervalMs: 0, maxSteps: 100000, maxDurationMs: 600000,
      system0: [{ id: "pixels", policy }] });
    send({ type: "ready_frame" });
    session.setGoal(msg.goal).then(result => {
      if (result.reason !== "cancelled") throw Error(result.error?.message ?? result.reason);
    });
  } else if (msg.type === "frame") {
    latest = msg;
    nextFrame.resolve();
    nextFrame = Promise.withResolvers();
  } else if (msg.type === "stop") {
    session.stop();
    pending?.resolve({ acted, action: "wait" });
    latest = { n: last + 1, acted };
    nextFrame.resolve();
    await session.close();
    break;
  } else pending.resolve(msg);
}
