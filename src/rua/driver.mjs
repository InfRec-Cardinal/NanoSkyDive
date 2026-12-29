import { createRobotEnvironment } from "../environments/robot.mjs";

// An existing REA robot environment may be driven directly by AUA or placed
// behind the browser console. Its own observation/action schema stays intact.
export async function createRuaDriver({ environment, driver, execute = false, task = null }) {
  const robot = environment ?? createRobotEnvironment({ driver, execute });
  let { observation } = await robot.reset({ task });
  let moving = false, reading;
  return {
    id: "rua:" + robot.id,
    async capture({ signal } = {}) {
      if (!moving && robot.observe) {
        reading = robot.observe({ signal });
        observation = await reading;
        reading = null;
      }
      return { state: observation.state, images: observation.images, actions: observation.actions };
    },
    async dispatch(action, { canCommit, signal }) {
      if (moving || !canCommit()) return { committed: false, reason: "unavailable" };
      moving = true;
      let stopping;
      const interrupt = () => { stopping = robot.stop?.(); };
      try {
        if (reading) await reading;
        if (!canCommit()) return { committed: false, reason: "cancelled" };
        signal?.addEventListener("abort", interrupt, { once: true });
        const result = await robot.step(action, { observation, signal });
        observation = result.observation;
        return { committed: true, info: result.info, success: result.success, terminated: result.terminated };
      } finally {
        signal?.removeEventListener("abort", interrupt);
        try { await stopping; } finally { moving = false; }
      }
    },
    async close() { await robot.stop?.(); await robot.close?.(); },
  };
}
