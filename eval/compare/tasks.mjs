import { resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = process.env.MINIWOB_ROOT ?? fileURLToPath(new URL("./upstream", import.meta.url));
export const tasks = ["click-test", "focus-text", "focus-text-2", "click-dialog",
  "click-test-2", "click-test-transfer", "click-button-sequence", "button-delay",
  "simon-says", "chase-circle"];

// Match the public test-mode API in miniwob/selenium_instance.py. The driver
// receives the instruction, screenshots and a terminal reward only.
export async function start(page, task, seed) {
  if (!tasks.includes(task)) throw new Error("Unknown MiniWoB++ task: " + task);
  await page.goto(pathToFileURL(resolve(root, "miniwob/html/miniwob", task + ".html")).href);
  await page.mouse.move(500, 300);
  return page.evaluate(s => {
    Math.seedrandom(s);
    core.setDataMode("test");
    core.startEpisodeReal();
    return { goal: core.getUtterance() };
  }, seed);
}

export function result(page) {
  return page.evaluate(() => WOB_DONE_GLOBAL ? {
    score: WOB_REWARD_GLOBAL,
    raw: WOB_RAW_REWARD_GLOBAL,
    reason: WOB_REWARD_REASON,
  } : null);
}
