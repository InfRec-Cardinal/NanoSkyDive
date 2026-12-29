import { browserActions } from "./actions.mjs";

const navigationError = /Execution context was destroyed|screenshot while page is navigating/i;

// Runs in the controlled document. Keep element identity stable across video
// frames without annotating the DOM or retaining nodes after they disappear.
function readSurface({ serial, point, capture }) {
  const root = document.documentElement;
  const key = Symbol.for("NanoSkyDive.surface");
  const state = root[key] ??= { documentId: serial, nodes: new WeakMap(), nextId: 0 };
  function idOf(element) {
    if (!element) return null;
    if (!state.nodes.has(element)) state.nodes.set(element, `${state.documentId}:${++state.nextId}`);
    return state.nodes.get(element);
  }
  const selector = [
    "button", "a[href]", "input", "select", "textarea", "summary", "canvas", "label[for]",
    "[contenteditable=true]", "[onclick]", "[tabindex]", "[role=button]", "[role=link]",
    "[role=checkbox]", "[role=radio]", "[role=menuitem]", "[role=tab]", "[role=option]",
  ].join(",");
  function hit(x, y) {
    const node = document.elementFromPoint(x, y)?.closest(selector);
    if (!node || node.matches(':disabled,[aria-disabled="true"]') ||
        !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
    return node;
  }
  function describe(node) {
    const label = node.getAttribute("aria-label") || node.labels?.[0]?.innerText ||
      node.innerText || node.placeholder || node.title || (node.type === "submit" ? node.value : "");
    return {
      id: idOf(node),
      role: node.getAttribute("role") || node.localName,
      label: label.trim().replace(/\s+/g, " ").slice(0, 200),
    };
  }
  const view = {
    documentId: state.documentId, url: location.href,
    width: innerWidth, height: innerHeight, scrollX, scrollY,
    focusedId: idOf(document.activeElement), hasFocus: document.hasFocus(),
  };
  if (!capture) {
    const node = point && hit(point.x, point.y);
    return { ...view, hit: node ? describe(node) : null };
  }
  const targets = [];
  for (const node of document.querySelectorAll(selector)) {
    const box = node.getBoundingClientRect();
    const left = Math.max(0, box.left), right = Math.min(innerWidth, box.right);
    const top = Math.max(0, box.top), bottom = Math.min(innerHeight, box.bottom);
    if (right <= left || bottom <= top) continue;
    const x = Math.floor((left + right) / 2), y = Math.floor((top + bottom) / 2);
    if (hit(x, y) !== node) continue;
    targets.push({
      ...describe(node), x, y,
      rect: { x: left, y: top, width: right - left, height: bottom - top },
    });
  }
  return { ...view, targets, text: document.body?.innerText.slice(0, 3000) ?? "" };
}

function staleReason(frame, live, point) {
  if (frame.documentId !== live.documentId || frame.url !== live.url) return "document-changed";
  if (frame.focusedId !== live.focusedId || frame.hasFocus !== live.hasFocus) return "focus-changed";
  if (frame.width !== live.width || frame.height !== live.height ||
      frame.scrollX !== live.scrollX || frame.scrollY !== live.scrollY) return "viewport-changed";
  if (!point) return null;
  // Bind the click to the intended control in the original frame. A canvas
  // below a panel can still be visible and clickable after the panel closes.
  const candidates = frame.targets.filter(({ rect: { x, y, width, height } }) =>
    x <= point.x && point.x < x + width && y <= point.y && point.y < y + height);
  const target = candidates.length === 1 ? candidates[0] :
    candidates.find(({ x, y }) => x === point.x && y === point.y);
  if (!target || live.hit?.id !== target.id ||
      live.hit.label !== target.label || live.hit.role !== target.role) return "target-changed";
  return null;
}

/** A single Playwright Page in CSS pixels. Its owner controls page/browser lifetime. */
export async function createBrowserDriver(page, { pixels = true } = {}) {
  let serial = 0;
  let closed = false;

  async function snapshot() {
    if (closed) throw new Error("Browser driver is closed");
    const surface = await page.evaluate(readSurface, { serial: ++serial, capture: true });
    if (!pixels) return surface;
    const jpeg = await page.screenshot({ type: "jpeg", quality: 80, scale: "css" });
    return { ...surface, jpeg };
  }

  async function capture() {
    try {
      return await snapshot();
    } catch (error) {
      if (!navigationError.test(error.message)) throw error;
      // A cached load event may still belong to the previous document. Poll
      // inside the live execution context so Playwright follows the navigation.
      const ready = await page.waitForFunction(() => document.readyState !== "loading");
      await ready.dispose();
      return snapshot();
    }
  }

  async function dispatch(action, { frame, canCommit }) {
    const { name, arguments: args } = action;
    const point = name === "click" ? { x: args.x, y: args.y } : null;
    if (closed || !canCommit()) return { committed: false, reason: "cancelled" };
    let live;
    try {
      live = await page.evaluate(readSurface, { serial: ++serial, point });
    } catch (error) {
      if (navigationError.test(error.message)) return { committed: false, reason: "document-changed" };
      throw error;
    }
    const reason = staleReason(frame, live, point);
    if (reason) return { committed: false, reason };

    // Do not await anything between this check and the Playwright input call.
    // Once handed to the browser, an input cannot be recalled.
    if (closed || !canCommit()) return { committed: false, reason: "cancelled" };
    switch (name) {
      case "click": await page.mouse.click(args.x, args.y); break;
      case "move": await page.mouse.move(args.x, args.y); break;
      case "type": await page.keyboard.insertText(args.text); break;
      case "press": await page.keyboard.press(args.key); break;
      case "scroll": await page.mouse.wheel(args.dx, args.dy); break;
      default: throw new RangeError(`Unknown browser action: ${name}`);
    }
    return { committed: true };
  }

  return { id: "cua:browser", captureOnAction: true, actions: browserActions, capture, dispatch, close() { closed = true; } };
}
