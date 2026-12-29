import { readFile } from "node:fs/promises";
import { createRuaDriver } from "../../src/rua/driver.mjs";
import { clickTarget } from "../../src/cua/commands.mjs";

// Three stations, one object and a binary gripper. No physical device.
export function createTabletop() {
  const commands = ["A", "B", "C", "Grip", "Release"];
  const actions = [{ name: "arm", parameters: { type: "object", required: ["command"],
    properties: { command: { type: "string", enum: commands } }, additionalProperties: false } }];
  let arm, block, held, moves;
  const observe = () => ({ state: { arm, block, held, moves } });
  return {
    describe: () => ({ actions, metadata: { fixture: true } }),
    reset() { arm = "B"; block = "A"; held = false; moves = 0; return observe(); },
    observe,
    step({ arguments: { command } }, { execute }) {
      if (execute) {
        if (command === "Grip") held = arm === block;
        else if (command === "Release") held = false;
        else arm = command;
        if (held) block = arm;
        moves++;
      }
      return observe();
    },
  };
}

export async function mountArm(page) {
  const robot = await createRuaDriver({ driver: createTabletop(), execute: true });
  await page.exposeFunction("operate", async command => {
    if (command) await robot.dispatch({ name: "arm", arguments: { command } }, { canCommit: () => true });
    return (await robot.capture()).state;
  });
  await page.setContent(await readFile(new URL("./arm.html", import.meta.url), "utf8"));
  await page.waitForSelector("body[data-ready]");
  return robot;
}

function destination(text) {
  return /(?:to |到|至)\s*([abc])\b/iu.exec(text)?.[1].toUpperCase();
}

export function createArmPolicy() {
  return {
    id: "arm-panel",
    decide({ task, observation }) {
      const { frame } = observation;
      const target = destination(task.instruction);
      const match = /Arm ([ABC]) · Block ([ABC]) · (Holding|Open)/u.exec(frame.text);
      if (!match || !target) return { action: { name: "wait", arguments: {} } };
      const [, arm, block, grip] = match;
      if (grip === "Open" && block === target) return { action: { name: "done", arguments: {} } };
      const next = grip === "Open" ? (arm === block ? "Grip" : block)
        : (arm === target ? "Release" : target);
      return { action: clickTarget(frame, next) };
    },
  };
}
export function armRoute({ task }) {
  return { candidateId: destination(task.instruction) ? "arm-panel" : "controls" };
}
