// The referee owns the browser. No worker can query a task's hidden state.
import assert from "node:assert/strict";
import { createConnection } from "node:net";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { tasks, start, result } from "./tasks.mjs";

const [agent, task, seed = "1"] = process.argv.slice(2);
const arena = ["cups", "foley"].includes(task);
assert.ok(["nano","flash","mini"].includes(agent) && (arena || tasks.includes(task)));
const viewport = { width: 1280, height: 800 };
const root = fileURLToPath(new URL(".", import.meta.url));
const python = process.env.BENCH_PYTHON || "python3";
const args = file => [python, ["-B", resolve(root, file)]];
const frameMs = Number(process.env.FRAME_MS || 80);
const outDir = process.env.OUT_DIR || "outputs/comparison";
const name = agent + "-" + task + "-" + seed;
const times = [], frames = new Map();
let stopped = false, acted = 0, n = 0, goal, began, page, capture;
const failure = Promise.withResolvers();
failure.promise.catch(() => {});
const children = [];
function channel([program, argv], socketPath) {
  if (socketPath) {
    const socket = createConnection(socketPath);
    socket.on("error", failure.reject);
    const lines = createInterface({ input:socket })[Symbol.asyncIterator]();
    return {
      send(msg) { socket.write(JSON.stringify(msg) + "\n"); },
      async read() { return JSON.parse((await lines.next()).value); },
      close() { socket.end(); }
    };
  }
  const child = spawn(program, argv, { stdio: ["pipe", "pipe", "inherit"] });
  children.push(child);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.on("error", failure.reject);
  child.on("exit", code => { if (!stopped) failure.reject(new Error(program + " exited " + code)); });
  return {
    send(msg) { child.stdin.write(JSON.stringify(msg) + "\n"); },
    async read() {
      const line = await lines.next();
      if (line.done) throw Error("closed pipe");
      return JSON.parse(line.value);
    },
  };
}
const actor = channel(agent === "nano" ? [process.execPath,[resolve(root, "nano.mjs")]] : args(agent + ".py"));
const vision = channel(args(arena ? task + ".py" : "policy.py"), arena ? undefined : process.env.VISION_SOCKET);
const browser = await chromium.launch({ channel:"chromium", executablePath:process.env.CHROMIUM_PATH });
const now = () => performance.now() - began;
async function feed() {
  while (!stopped) {
    const at = now(), ack = acted;
    const jpeg = (await page.screenshot({ type:"jpeg", quality:80, scale:"css" })).toString("base64");
    if (stopped) break;
    frames.set(++n, { jpeg, at, ready:now() });
    frames.delete(n - 256);
    actor.send({ type:"frame", n, acted:ack, jpeg });
    await delay(Math.max(0, frameMs - (now() - at)));
  }
}
async function bridge() {
  const pending = [];
  while (!stopped) {
    const msg = await actor.read();
    if (stopped) break;
    if (msg.type === "infer") {
      const { jpeg, at, ready } = frames.get(msg.n);
      const record = { n:msg.n, capture:at, ready, infer:now() };
      times.push(record);
      vision.send({ jpeg, task, goal, n:msg.n, step:acted, ...(arena && { captureMs:at }) });
      const decision = await vision.read();
      if (stopped) break;
      record.action = decision.action;
      record.decided = now();
      if (decision.action !== "wait") pending.push(record);
      actor.send({ type:"decision", n:msg.n, ...decision });
    } else {
      assert.equal(msg.type,"act");
      const record = pending.shift();
      assert.equal(record.n,msg.n);
      assert.equal(record.action,msg.action);
      record.sent=now();
      await page.mouse[msg.action](msg.x,msg.y);
      record.receipt=now();
      actor.send({ type:"receipt", n:msg.n, acted:++acted });
    }
  }
}
async function play() {
  assert.equal((await actor.read()).type,"ready");
  if (!arena) assert.equal((await vision.read()).type,"ready");
  page = await browser.newPage({ viewport, offline:true });
  page.setDefaultTimeout(8000);
  if (arena) {
    const folder = resolve(process.env.MINISKYDIVE_ROOT, "skydive-arena");
    if (task === "foley") {
      await page.goto(pathToFileURL(resolve(folder,"index.html")).href + "?lang=en");
      await page.click('[href="#foley"]');
      await page.click("#choose");
      for (const [key,value] of Object.entries({role:"agent", mode:"ladder", level:"1", edition:"advanced", seedMode:"official"}))
        await page.click('#' + key + ' [data-value="' + value + '"]');
      await page.click("#save");
      await page.click("#agentGuide");
      goal = await page.locator("#prompt").inputValue();
      await page.click("#close");
    } else {
      await page.goto(pathToFileURL(resolve(folder,"cups.html")).href + "?lang=en&role=agent");
      goal = "Follow the pearl as the cups move. Click the cup hiding the pearl when prompted. If there are two, select both.";
    }
  } else ({goal} = await start(page,task,seed));
  actor.send({ type:"start", goal, ...viewport });
  assert.equal((await actor.read()).type,"ready_frame");
  if (arena) await page.click(task === "foley" ? "#start" : "#btnStart");
  began = performance.now();
  capture = feed();
  capture.catch(failure.reject);
  bridge().catch(failure.reject);
  let score, ended;
  if (arena) {
    const button = task === "foley" ? "#download" : "#rDownload";
    await page.waitForSelector(button,{timeout:360000});
    ended=now();
    stopped=true;
    const download = page.waitForEvent("download");
    await page.click(button);
    const data = await (await download).createReadStream();
    let raw = "";
    for await (const piece of data) raw+=piece;
    score = JSON.parse(raw);
  } else {
    do {
      await delay(12);
      score = await result(page);
      if (now() > 30000) throw Error("No terminal MiniWoB reward");
    } while (!score);
  }
  const elapsedMs=ended ?? now();
  stopped = true;
  const attempts = times.filter(t => t.receipt);
  const durations = attempts.map(t=>t.receipt - t.capture).sort((a,b)=>a-b);
  const quantile = p => durations.length ? +durations[Math.ceil(p*durations.length)-1].toFixed(2) : null;
  const summary = { agent, task, seed, frameMs, frames:n, decisions:times.length, actions:attempts.length,
    p50:quantile(.5), p95:quantile(.95), elapsedMs:Math.round(elapsedMs) };
  await mkdir(outDir,{recursive:true});
  await writeFile(resolve(outDir,name+".json"),JSON.stringify({summary,score,times}));
  console.log(JSON.stringify({...summary,score:score.average ?? score.summary ?? score.score,raw:score.raw}));
}
try { await Promise.race([play(),failure.promise]); }
finally {
  stopped = true;
  vision.close?.();
  for (const child of children) {
    if (child === children[1]) child.stdin.end(); else if (!child.stdin.destroyed) child.stdin.end('{"type":"stop"}\n');
    const kill = setTimeout(() => child.kill(),800);
    child.once("exit",()=>clearTimeout(kill));
  }
  await capture?.catch(()=>{});
  await browser.close();
}
