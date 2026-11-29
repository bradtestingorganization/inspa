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

/** One table for the run: what `--real-world` prints and writes to real-world/report.md. */
export function renderRealWorldReport(results, { missing = [] } = {}) {
  const rows = results.map((r) => {
    const install = r.install ? (r.install.ok ? (r.install.cached ? "cached" : secs(r.install.ms)) : "failed") : "-";
    const dev = r.dev ? (r.dev.ok ? secs(r.dev.readyMs) : "failed") : "-";
    const canvas = !r.canvas ? "-" : r.canvas.ok ? `pass (${r.canvas.sources?.exact ?? 0}/${r.canvas.sources?.total ?? 0} exact)` : "failed";
    const routes = r.routes?.length ? r.routes.map((p) => `${p.route} ${p.ok ? "ok" : (p.status ?? "x")}`).join(", ") : "-";
    return `| ${r.name} | ${r.framework} | \`${r.sha.slice(0, 12)}\` | ${install} | ${dev} | ${routes} | ${canvas} | ${
      r.ok
        ? "pass"
        : `**fail**: ${String(r.error ?? "")
            .split("\n")[0]
            .replaceAll("|", "\\|")
            .slice(0, 160)}`
    } |`;
  });
  const passed = results.filter((r) => r.ok).length;
  const noCanvas = results.filter((r) => !r.canvas).map((r) => r.name);
  return [
    `Real-world apps: ${passed}/${results.length} passed (started, rendered every route, and the canvas where the app has a canvas entry)`,
    "",
    "| App | Framework | Pinned | Install | Dev ready | Routes | Canvas | Outcome |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    ...(missing.length ? ["", `No app yet for: ${missing.join(", ")}`] : []),
    ...(noCanvas.length ? ["", `Canvas not run (no canvas entry yet, or the run stopped before it): ${noCanvas.join(", ")}.`] : []),
    "",
    "The canvas check opens one route in the canvas frame, selects an element and makes one direct text edit; the other routes and the hand-off are not checked on the canvas yet (#229).",
  ].join("\n");
}
