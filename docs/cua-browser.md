# Browser control

The browser driver binds an AUA session to one Playwright page. The session owns the observation loop and serializes writes. The caller owns the page and browser.

Install the dependencies from the repository root and run the browser tests.

```sh
npm install
npx playwright install chromium
node --test test/cua-browser.test.mjs
```

Set `CHROMIUM_PATH` to select an existing Chromium executable. The tests use local pages, including a real navigation during observation.

### Choosing the observation

`createBrowserDriver(page)` captures both DOM state and JPEG pixels. Pass `{ pixels: false }` as the second argument for controllers that only need visible labels, focus, control geometry and text. The CLI selects this mode automatically for label commands and the scripted arm panel when no model or planner is configured. Both modes perform the same live target check before submitting input.

## A single input

This example exercises the same commit boundary used by the session. Run it as an ES module from the repository root.

```js
import { chromium } from "playwright";
import { createBrowserDriver } from "./src/cua/browser.mjs";

const browser = await chromium.launch({ channel: "chromium", executablePath: process.env.CHROMIUM_PATH });
const page = await browser.newPage();
const driver = await createBrowserDriver(page);
try {
  await page.setContent('<button onclick="this.textContent=\'Moving\'">Forward</button>');
  const intent = new AbortController();
  const frame = await driver.capture();
  const { x, y } = frame.targets.find(target => target.label === "Forward");
  const receipt = await driver.dispatch(
    { name: "click", arguments: { x, y } },
    { frame, canCommit: () => !intent.signal.aborted },
  );
  console.log(receipt, (await driver.capture()).text);
} finally {
  await driver.close();
  await browser.close();
}
```

By default, `capture()` returns a viewport JPEG buffer, CSS pixel dimensions, URL, scroll position, document and focus identity, the first 3,000 characters of rendered body text, and visible controls. Each target exposes its stable DOM identity, label, role, clipped rectangle and a center point. A navigation that interrupts the read triggers one fresh capture after DOM content loads. A screenshot and a DOM read are separate browser operations.

| Action | Arguments | Effect |
| --- | --- | --- |
| `click` | `x, y` | Click a visible control in the original frame |
| `move` | `x, y` | Move the pointer in the viewport |
| `type` | `text` | Insert Unicode text at the current focus |
| `press` | `key` | Send a Playwright key or chord |
| `scroll` | `dx, dy` | Send a wheel event at the current pointer |

## When an input becomes final

Pass the exact frame used for the decision. The driver reads the live document again, checks the viewport and focus, and hit-tests each click. A replaced node, a relabelled button, or an overlay invalidates the proposal. A synchronous `canCommit()` check runs immediately before the Playwright call. A rejected proposal returns `{ committed: false, reason }`. Reobserve before proposing another action.

Once the browser input call starts, the driver cannot recall it. A receipt with `committed: true` reports input delivery. Verify the application outcome using a subsequent frame. Closing the driver rejects pending proposals at their next check and leaves the page open.

The driver targets top-level DOM controls, links, explicit interactive roles and canvas elements with visible centers. For overlapping controls use the center supplied by the driver. It treats a canvas as one surface and cannot detect a moving object within its pixels. A policy controlling such an object needs its own freshness check. Nested frames, shadow roots and arbitrary desktop windows are outside this adapter.
