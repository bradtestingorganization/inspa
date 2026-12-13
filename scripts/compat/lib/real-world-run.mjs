// Real-world apps, part 2 (#229): get a checked-out app running. Install it (cached per pinned commit
// and install recipe), run its setup steps, start its own dev server on a free port, and open every
// route it lists. What a run found goes into one result per app and one Markdown table for all.
//
// It answers the question that comes first: does the app start here, without secrets? Opening the
// canvas on it (the pick and the direct edit) is lib/real-world-canvas.mjs, for apps with a `canvas` entry.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { cleanEnv, registerGroup, unregisterGroup } from "./prepare.mjs";
import { makeRealCell } from "./real-world-make-real.mjs";
import { promptCell } from "./real-world-prompt.mjs";

export const INSTALL_STAMP = ".compat-install.json";
const PORT = "{port}";
/** A local URL a dev server prints when it is up ("Local: http://localhost:5173/"). */
const LOCAL_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):(\d{2,5})/;
/** Colour codes between "http://localhost:" and the port (Vite prints the port in bold). */
const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `{port}` in a command's arguments or an env value becomes the port the run picked. */
export const withPort = (value, port) => value.replaceAll(PORT, String(port));

/** The app's env with the port filled in, plus PORT itself (Next, Express and most servers read it). */
export function devEnv(app, port) {
  const env = { PORT: String(port), BROWSER: "none" };
  for (const [k, v] of Object.entries(app.env ?? {})) env[k] = withPort(v, port);
  return env;
}

/**
 * What tells a tool that a coding agent runs it (the `am-i-vibing` and `std-env` lists). The harness
 * runs the app the way its owner would; under an agent's session Astro 7 would start its dev server
 * in the background and exit, out of reach of the harness's process group.
 */
const AGENT_ENV = [
  "AI_AGENT",
  "CLAUDECODE",
  "CODEX_SANDBOX",
  "CODEX_THREAD_ID",
  "CURSOR_AGENT",
  "GEMINI_CLI",
  "OPENCODE",
  "AUGMENT_AGENT",
  "COPILOT_AGENT",
  "COPILOT_CLI",
  "JUNIE_DATA",
  "JUNIE_SHIM_PATH",
  "GOOSE_PROVIDER",
  "REPL_ID",
];

/**
 * The env an app's commands get: no agent markers, no telemetry, and no NODE_ENV from the harness
 * (vitest sets it to test), unless the app's own `env` sets one.
 */
export function appEnv(env, app) {
  const out = { NEXT_TELEMETRY_DISABLED: "1", ASTRO_TELEMETRY_DISABLED: "1", ...env };
  for (const k of Object.keys(out)) if (AGENT_ENV.includes(k) || k.startsWith("CLAUDE_CODE")) delete out[k];
  if (!app.env?.NODE_ENV) delete out.NODE_ENV;
  return out;
}

/** A port nobody listens on right now. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * When the install in a checkout is still good: the same pinned commit, install and setup commands,
 * lockfile, Node major and platform. Anything else reinstalls.
 */
export function installKey(app, appDir, runtime = { node: process.versions.node, platform: process.platform, arch: process.arch }) {
  const lockfile = app.lockfile && existsSync(join(appDir, app.lockfile)) ? readFileSync(join(appDir, app.lockfile), "utf8") : "";
  return createHash("sha256")
    .update(JSON.stringify({ sha: app.sha, dir: app.dir ?? null, install: app.install, setup: app.setup ?? [], env: app.env ?? {} }))
    .update(lockfile)
    .update(`\nnode ${runtime.node.split(".")[0]} ${runtime.platform} ${runtime.arch}`)
    .digest("hex")
    .slice(0, 16);
}

/** Run one command to its end. Never throws: returns `{ argv, code, ms, tail }`. */
export function runCommand(argv, { cwd, env, timeoutMs = 20 * 60_000 }) {
  const t0 = Date.now();
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
  return { argv, code: r.error?.code === "ETIMEDOUT" ? null : r.status, timedOut: r.error?.code === "ETIMEDOUT", ms: Date.now() - t0, tail: out.slice(-3000) };
}

/**
 * Install the app and run its setup steps, once per install key: a later run with the same key
 * reuses node_modules and what setup made. Returns `{ ok, cached, ms, steps, error }`; `steps` are
 * the commands that ran, each `{ argv, code, ms }`, and the failing one keeps the end of its output.
 */
export function installApp(app, { repoDir, appDir, log = () => {}, run = runCommand, env = process.env, timeoutMs } = {}) {
  const t0 = Date.now();
  const stampFile = join(repoDir, INSTALL_STAMP);
  const key = installKey(app, appDir);
  try {
    if (JSON.parse(readFileSync(stampFile, "utf8")).key === key && existsSync(join(appDir, "node_modules")))
      return { ok: true, cached: true, ms: Date.now() - t0, steps: [], error: null };
  } catch {
    // not installed yet, or by another recipe
  }
  const cmdEnv = appEnv(cleanEnv({ CI: "1", ...Object.fromEntries(Object.entries(app.env ?? {}).filter(([, v]) => !v.includes(PORT))) }, env), app);
  const steps = [];
  for (const [i, argv] of [app.install, ...(app.setup ?? [])].entries()) {
    log(`${app.name}: ${i === 0 ? "install" : "setup"}: ${argv.join(" ")}`);
    const r = run(argv, { cwd: appDir, env: cmdEnv, timeoutMs });
    steps.push({ argv, code: r.code, ms: r.ms });
    if (r.code !== 0) {
      steps[steps.length - 1].tail = r.tail;
      const why = r.timedOut ? "did not finish in time" : `exited ${r.code}`;
      return { ok: false, cached: false, ms: Date.now() - t0, steps, error: `${i === 0 ? "install" : "setup"} \`${argv.join(" ")}\` ${why}` };
    }
  }
  const ms = Date.now() - t0;
  writeFileSync(stampFile, `${JSON.stringify({ key, installedAt: new Date().toISOString(), ms }, null, 2)}\n`);
  return { ok: true, cached: false, ms, steps, error: null };
}

/** Is anything answering HTTP at `url`? Any status counts: the server is up. */
async function answers(url, fetchImpl) {
  try {
    const res = await fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
    await res.body?.cancel().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * Start the app's own dev command on `port`, in a process group of its own (registered, so the
 * matrix can stop it when this run is killed). Resolves `{ child, url, readyMs, log }` once its
 * server answers HTTP, on `port` or on the local URL it printed; rejects when it exits first or
 * does not answer within `timeoutMs` (the error carries `child` and the end of its output).
 */
export function startDev(
  app,
  appDir,
  { port, env = process.env, timeoutMs = 240_000, pollMs = 500, fetchImpl = fetch, spawnImpl = spawn, onSpawn = () => {} } = {},
) {
  const t0 = Date.now();
  const argv = app.dev.map((a) => withPort(a, port));
  let out = "";
  const child = spawnImpl(argv[0], argv.slice(1), {
    cwd: appDir,
    env: appEnv(cleanEnv(devEnv(app, port), env), app),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  registerGroup(child.pid, env);
  onSpawn(child);
  const keep = (buf) => {
    out = (out + buf.toString()).slice(-200_000);
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  let exited = null;
  child.once("exit", (code, signal) => (exited = { code, signal }));
  child.once("error", (err) => (exited = { code: null, signal: null, error: err.message }));
  return (async () => {
    const fail = (message) => {
      const err = new Error(`${message}\n${out.slice(-2000)}`);
      err.child = child;
      throw err;
    };
    const deadline = t0 + timeoutMs;
    for (;;) {
      const printed = LOCAL_URL_RE.exec(out.replace(ANSI_RE, ""));
      const candidates = [`http://localhost:${port}`, ...(printed && Number(printed[1]) !== port ? [`http://localhost:${printed[1]}`] : [])];
      for (const url of candidates) if (await answers(`${url}/`, fetchImpl)) return { child, url, readyMs: Date.now() - t0, log: () => out };
      if (exited)
        fail(
          `\`${argv.join(" ")}\` ${exited.error ? `could not start: ${exited.error}` : `exited (${exited.signal ?? `code ${exited.code}`})`} before its server answered`,
        );
      if (Date.now() >= deadline) fail(`\`${argv.join(" ")}\` did not answer on port ${port} within ${Math.round(timeoutMs / 1000)}s`);
      await sleep(pollMs);
    }
  })();
}

/** Stop a dev server and everything it started: SIGTERM to its group, SIGKILL after `graceMs`. */
export async function stopDev(child, { graceMs = 5000, env = process.env } = {}) {
  if (!child || child.pid === undefined) return;
  const group = (sig) => {
    try {
      if (process.platform === "win32") child.kill(sig);
      else process.kill(-child.pid, sig);
    } catch {
      // already gone
    }
  };
  if (child.exitCode === null && child.signalCode === null) {
    const gone = new Promise((r) => child.once("exit", r));
    group("SIGTERM");
    await Promise.race([gone, sleep(graceMs)]);
  }
  group("SIGKILL");
  unregisterGroup(child.pid, env);
}

/**
 * Open each route the way a browser would and say whether it rendered: a 2xx HTML page after
 * redirects. The first request of a route can be slow (Next compiles it then), hence the long limit.
 */
export async function probeRoutes(url, routes, { fetchImpl = fetch, timeoutMs = 120_000 } = {}) {
  const results = [];
  for (const route of routes) {
    const t0 = Date.now();
    try {
      const res = await fetchImpl(new URL(route, url).href, { redirect: "follow", headers: { accept: "text/html" }, signal: AbortSignal.timeout(timeoutMs) });
      const type = res.headers.get("content-type") ?? "";
      const body = await res.text();
      const html = /html/i.test(type) || /^\s*<(!doctype|html)/i.test(body);
      const error =
        res.status < 200 || res.status >= 300 ? `HTTP ${res.status}` : html ? null : `HTTP ${res.status}, not an HTML page (${type || "no content-type"})`;
      results.push({ route, status: res.status, ok: error === null, ms: Date.now() - t0, error });
    } catch (err) {
      results.push({ route, status: null, ok: false, ms: Date.now() - t0, error: String(err.cause?.message ?? err.message ?? err) });
    }
  }
  return results;
}

const secs = (ms) => (ms == null ? "-" : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`);

/**
 * Where an app's run failed, from its result: `infra` for a stage before its dev server answered
 * (checkout, install and setup, the dev server's start), which the harness retries once; `product`
 * for anything after (a route, the canvas, the direct edit, the prompts), which it never retries. Null when it passed.
 */
export function failureKind(r) {
  if (r.ok) return null;
  if (r.checkout && !r.checkout.ok) return { kind: "infra", stage: "checkout" };
  if (r.install && !r.install.ok) return { kind: "infra", stage: r.install.steps?.length > 1 ? "setup" : "install" };
  if (r.dev && !r.dev.ok) return { kind: "infra", stage: "dev" };
  if (r.canvas && !r.canvas.ok) return { kind: "product", stage: "canvas" };
  if (r.prompts && !r.prompts.ok) return { kind: "product", stage: "prompt" };
  if (r.makeReal && !r.makeReal.ok) return { kind: r.makeReal.infra ? "infra" : "product", stage: "make-real" };
  return { kind: "product", stage: "routes" };
}

/** The lane that owns a failure: the canvas, its direct edit and the prompts are the engine's, the rest the harness's. */
export const owningLane = (failure) =>
  failure?.stage === "make-real" && failure.kind === "product" ? "drafts" : failure?.stage === "canvas" || failure?.stage === "prompt" ? "engine" : "platform";

const cell = (s) =>
  String(s ?? "")
    .split("\n")[0]
    .replaceAll("|", "\\|")
    .slice(0, 160);

const TABLE_HEAD = [
  "| App | Framework | Pinned | Install | Dev ready | Routes | Canvas | Prompts | Make it real | Outcome |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
];

/** One app's row of the table. */
export function reportRow(r) {
  const install = r.install ? (r.install.ok ? (r.install.cached ? "cached" : secs(r.install.ms)) : "failed") : "-";
  const dev = r.dev ? (r.dev.ok ? secs(r.dev.readyMs) : "failed") : "-";
  const exact = r.canvas?.sources ? ` (${r.canvas.sources.exact ?? 0}/${r.canvas.sources.total ?? 0} exact)` : "";
  const canvas = !r.canvas ? "-" : `${r.canvas.ok ? "pass" : "failed"}${exact}`;
  const prompts = r.prompts ? cell(promptCell(r.prompts)) : "-";
  const makeReal = r.makeReal ? cell(`${makeRealCell(r.makeReal)}${r.makeReal.ms ? ` (${secs(r.makeReal.ms)})` : ""}`) : "-";
  const routes = r.routes?.length ? r.routes.map((p) => `${p.route} ${p.ok ? "ok" : (p.status ?? "x")}`).join(", ") : "-";
  const first = r.retried ? `${r.retried.stage}: ${cell(r.retried.error)}` : "";
  const failure = failureKind(r);
  const outcome = r.ok
    ? `pass${first ? ` after a retry (first attempt: ${first})` : ""}`
    : `**fail** (${failure.kind}, ${failure.stage}): ${cell(r.error)}${first ? `; retried once (first attempt: ${first})` : ""}`;
  return `| ${r.name} | ${r.framework} | \`${r.sha.slice(0, 12)}\` | ${install} | ${dev} | ${routes} | ${canvas} | ${prompts} | ${makeReal} | ${outcome} |`;
}

/** One table for the run: what `--real-world` prints and writes to real-world/report.md. */
export function renderRealWorldReport(results, { missing = [] } = {}) {
  const passed = results.filter((r) => r.ok).length;
  const noCanvas = results.filter((r) => !r.canvas).map((r) => r.name);
  const prompted = results.filter((r) => r.prompts);
  const promptsPassed = prompted.reduce((n, r) => n + (r.prompts.selected?.ok ? 1 : 0) + (r.prompts.open?.ok ? 1 : 0), 0);
  const madeReal = results.filter((r) => r.makeReal);
  const madeRealPassed = madeReal.filter((r) => r.makeReal.ok && !r.makeReal.na).length;
  const madeRealNa = madeReal.filter((r) => r.makeReal.na).length;
  const madeRealMs = madeReal.reduce((n, r) => n + (r.makeReal.ms ?? 0), 0);
  const withSources = results.filter((r) => r.canvas?.sources);
  const exact = withSources.reduce((n, r) => n + (r.canvas.sources.exact ?? 0), 0);
  const total = withSources.reduce((n, r) => n + (r.canvas.sources.total ?? 0), 0);
  const retried = results.filter((r) => r.retried).map((r) => `${r.name} (${r.retried.stage})`);
  return [
    `Real-world apps: ${passed}/${results.length} passed (started, rendered every route, and the canvas and prompts where the app has a canvas entry)`,
    "",
    ...(prompted.length
      ? [
          `Prompts: ${promptsPassed}/${prompted.length * 2} landed in the expected file across ${prompted.length} app(s) (one with a selection, one with nothing selected).`,
          "",
        ]
      : []),
    ...(madeReal.length
      ? [
          `Make it real: ${madeRealPassed}/${madeReal.length - madeRealNa} app(s) with a wireable router made a drawn screen a routed page${madeRealNa ? ` (${madeRealNa} n/a: no router)` : ""}, in ${secs(madeRealMs)} in all.`,
          "",
        ]
      : []),
    ...(withSources.length
      ? [`Exact selection: ${exact}/${total} elements across ${withSources.length} app(s) selected with their exact source (the engine owns misses).`, ""]
      : []),
    ...TABLE_HEAD,
    ...results.map(reportRow),
    ...(retried.length ? ["", `Retried once for an infrastructure failure (checkout, install, setup or the dev server's start): ${retried.join(", ")}.`] : []),
    ...(missing.length ? ["", `No app yet for: ${missing.join(", ")}`] : []),
    ...(noCanvas.length ? ["", `Canvas not run (no canvas entry yet, or the run stopped before it): ${noCanvas.join(", ")}.`] : []),
    "",
    "A failure is `infra` (checkout, install, setup, the dev server's start, Inspa not starting for Make it real: retried once) or `product` (a route, the canvas, the direct edit, a prompt, Make it real: never retried).",
    "The canvas check opens one route in the canvas frame, selects an element and makes one direct text edit; the other routes and Send to dev are not checked on the canvas yet (#229).",
    "Make it real (CP-6) runs on every app whose routes rendered: a recorded one-heading drawn draft made real at a new route (the editor's make-page) must add the one page the reply names, change the router file it names by one entry only (no other file for a file router), render the heading, and come back off with one undo. `n/a (no router)` is never red; a red files a drafts bug.",
    "The prompts (fake agent) then send one prompt with that element selected (it must land in the element's file, show in the frame and undo with ⌘Z) and one with nothing selected and the screen focused (it must land in the screen's page, not the shell).",
  ].join("\n");
}

/**
 * One bug per failing app for the workflow's notify job (real-world/bugs.json): the owning lane, a
 * title that stays the same from night to night (so a still-red app gets a comment, not a new issue),
 * and its table row under the header.
 */
/** A bug's title: the same every night for the same app and lane (the workflow builds the same one). */
export const bugTitle = (app, lane) => `compat real-world: ${app}${lane === "drafts" ? " make it real" : ""} failing on main`;

export function realWorldBugs(results) {
  const bugs = [];
  for (const r of results.filter((x) => !x.ok)) {
    const failure = failureKind(r);
    const lane = owningLane(failure);
    bugs.push({
      app: r.name,
      lane,
      kind: failure.kind,
      stage: failure.stage,
      title: bugTitle(r.name, lane),
      row: [...TABLE_HEAD, reportRow(r)].join("\n"),
    });
    // CP-6: a Make it real red behind an earlier red (the canvas, a prompt) still files its drafts bug, so every red
    // Make it real cell links one.
    if (failure.stage !== "make-real" && r.makeReal && !r.makeReal.ok && !r.makeReal.infra)
      bugs.push({
        app: r.name,
        lane: "drafts",
        kind: "product",
        stage: "make-real",
        title: bugTitle(r.name, "drafts"),
        row: [...TABLE_HEAD, reportRow(r)].join("\n"),
      });
  }
  return bugs;
}
