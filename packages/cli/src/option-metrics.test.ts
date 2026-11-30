// Option metrics (#456; master doc › E15 › RN-13 Option criteria, Build order P0-11): a fake ×3 run through the
// daemon's options route returns three options, each with the check pass's numbers (on-system, contrast and
// accessibility findings) stored with the option and served on the route; the bundle size change is there only when
// the app could be built, and left out (never 0) when it couldn't. Real git, the fake agent, a stub dev server.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import * as core from "@inspa/core";
import type { DevServerStarter } from "@inspa/core";
import { createOptionsCommand, DaemonEventSchema, listOptionsCommand, OptionMetricsSchema, type EventFrame, type OptionsMeasuredEvent } from "@inspa/protocol";
import { createVariantsApi, type VariantsApi } from "./api.js";
import { createEventBus, type EventBus } from "./event-bus.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const context = { target: { file: "src/App.tsx", line: 7, component: "App" } };

let dir: string;
let repo: string;
let server: Server | undefined;
let base: string;
let api: VariantsApi | undefined;

async function start(measureBundle: core.BundleMeasurer | false, events?: EventBus, measureLcp?: core.LcpMeasurer | false) {
  const startDevServer: DevServerStarter = async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => undefined });
  api = createVariantsApi({
    root: repo,
    agent: () => {
      const fake = new core.FakeAgent();
      return { name: "fake", run: (task, o) => fake.run(task, o), plan: (req, o) => fake.plan(req, o), planEdit: (req, o) => fake.planEdit(req, o) };
    },
    startDevServer,
    measureBundle,
    ...(measureLcp !== undefined ? { measureLcp } : {}),
    ...(events ? { events } : {}),
  });
  const handler = api;
  server = createServer((req, res) => {
    void handler.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const post = (p: string, body: unknown) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-option-metrics-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
});

afterEach(async () => {
  await api?.close();
  api = undefined;
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

it("a fake ×3 run: three options, each with onSystem, contrastIssues and a11yFindings; no bundleDeltaBytes when the app can't be built", async () => {
  // The default measurer (Vite) on an app with no Vite: it can't be built, so the size change is left out.
  await start(core.viteBundleMeasurer());
  const made = await post("/api/variants", { prompt: "Make the summary pop", context, n: 3 });
  expect(made.status).toBe(200);
  const body = createOptionsCommand.response.parse(await made.json());
  expect(body.variants.map((v) => v.letter)).toEqual(["a", "b", "c"]);
  for (const v of body.variants) {
    const m = OptionMetricsSchema.parse(v.metrics);
    expect(typeof m.onSystem).toBe("number");
    expect(m.onSystem).toBeGreaterThanOrEqual(0);
    expect(m.onSystem).toBeLessThanOrEqual(1);
    expect(m.contrastIssues).toBe(0);
    expect(m.a11yFindings).toBe(0);
    expect("bundleDeltaBytes" in m).toBe(false);
    expect("lcpDeltaMs" in m).toBe(false);
  }

  // Stored with the option: the list route serves the same numbers.
  const listed = listOptionsCommand.response.parse(await (await fetch(`${base}/api/variants`)).json());
  expect(listed.variants.map((v) => v.metrics)).toEqual(body.variants.map((v) => v.metrics));
  // The base build's worktree never stays behind.
  expect(git(repo, "worktree", "list")).not.toMatch(/-base\b/);
});

it("bundleDeltaBytes is the option's built size minus the base commit's, measured once for the base", async () => {
  const measured: string[] = [];
  // A stand-in build: the bytes of the app's src/ folder (the base commit's for the base worktree).
  const measure: core.BundleMeasurer = async (appDir) => {
    measured.push(path.basename(appDir));
    return core.dirBytes(path.join(appDir, "src"));
  };
  await start(measure);
  const made = await post("/api/variants", { prompt: "Make the summary pop", context, n: 3 });
  expect(made.status).toBe(200);
  const body = createOptionsCommand.response.parse(await made.json());
  const baseBytes = Buffer.byteLength(await readFile(path.join(repo, "src/App.tsx"), "utf8"));
  for (const v of body.variants) {
    const delta = v.metrics?.bundleDeltaBytes;
    expect(typeof delta).toBe("number");
    // The fake agent only grows App.tsx: the delta is exactly what it added there.
    const diff = v.diffs.find((d) => d.file === "src/App.tsx");
    expect(diff).toBeDefined();
    expect(delta).toBeGreaterThan(0);
    expect(delta).toBeLessThan(baseBytes);
  }
  expect(measured.filter((d) => d.endsWith("-base"))).toHaveLength(1);
  expect(measured.filter((d) => !d.endsWith("-base")).sort()).toEqual(body.variants.map((v) => v.id).sort());
  expect(git(repo, "worktree", "list")).not.toMatch(/-base\b/);
});

it("lcpDeltaMs is the option's LCP minus the base commit's, measured one app at a time, and served with the option", async () => {
  const order: string[] = [];
  let running = 0;
  let overlapped = false;
  // A stand-in for the browser load: the base page paints at 100 ms, each option later by its letter (a +10, b +20, c +30).
  const measureLcp: core.LcpMeasurer = async (appDir) => {
    if (running++ > 0) overlapped = true;
    order.push(path.basename(appDir));
    await new Promise((r) => setTimeout(r, 20));
    running--;
    const name = path.basename(appDir);
    return name.endsWith("-base") ? 100 : 100 + 10 * (name.charCodeAt(name.length - 1) - 96);
  };
  await start(false, undefined, measureLcp);
  const made = await post("/api/variants", { prompt: "Make the summary pop", context, n: 3 });
  expect(made.status).toBe(200);
  const body = createOptionsCommand.response.parse(await made.json());
  expect(body.variants.map((v) => [v.letter, v.metrics?.lcpDeltaMs])).toEqual([
    ["a", 10],
    ["b", 20],
    ["c", 30],
  ]);
  for (const v of body.variants) OptionMetricsSchema.parse(v.metrics);
  expect(order[0]).toMatch(/-base$/);
  expect(order.filter((d) => d.endsWith("-base"))).toHaveLength(1);
  expect(overlapped).toBe(false);
  const listed = listOptionsCommand.response.parse(await (await fetch(`${base}/api/variants`)).json());
  expect(listed.variants.map((v) => v.metrics?.lcpDeltaMs)).toEqual([10, 20, 30]);
  expect(git(repo, "worktree", "list")).not.toMatch(/-base\b/);
});

it("lcpDeltaMs is left out (never 0) when the base or the option can't be measured", async () => {
  const measureLcp: core.LcpMeasurer = async (appDir) => (path.basename(appDir).endsWith("-b") ? undefined : 120);
  await start(false, undefined, measureLcp);
  const made = await post("/api/variants", { prompt: "Make the summary pop", context, n: 2 });
  const body = createOptionsCommand.response.parse(await made.json());
  const byLetter = Object.fromEntries(body.variants.map((v) => [v.letter, v.metrics!]));
  expect(byLetter["a"]!.lcpDeltaMs).toBe(0);
  expect("lcpDeltaMs" in byLetter["b"]!).toBe(false);
});

it("measureBundle false: nothing is built, and the other metrics are still there", async () => {
  await start(false);
  const made = await post("/api/variants", { prompt: "Make the summary pop", context, n: 2 });
  const body = createOptionsCommand.response.parse(await made.json());
  expect(body.variants).toHaveLength(2);
  for (const v of body.variants) {
    expect(v.metrics).toBeDefined();
    expect("bundleDeltaBytes" in v.metrics!).toBe(false);
  }
});

it("the event socket: options.measured carries every option's metrics after ×3 and after a retry, as the route serves them", async () => {
  const events = createEventBus();
  const frames: EventFrame[] = [];
  events.subscribe((f) => frames.push(f));
  await start(false, events);
  const made = await post("/api/variants", { prompt: "Make the summary pop", context, n: 3 });
  expect(made.status).toBe(200);
  const body = createOptionsCommand.response.parse(await made.json());

  const measured = () => frames.map((f) => f.event).filter((e): e is OptionsMeasuredEvent => e.type === "options.measured");
  expect(measured()).toHaveLength(1);
  const first = measured()[0]!;
  expect(first.reason).toBe("made");
  expect(first.options).toEqual(body.variants.map((v) => ({ id: v.id, letter: v.letter, metrics: v.metrics })));
  for (const o of first.options) expect(typeof o.metrics?.onSystem).toBe("number");

  const target = body.variants[1]!;
  const retried = await post("/api/variants/regenerate", { id: target.id, mode: "retry" });
  expect(retried.status).toBe(200);
  const after = listOptionsCommand.response.parse(await (await fetch(`${base}/api/variants`)).json());
  expect(measured()).toHaveLength(2);
  const second = measured()[1]!;
  expect(second.reason).toBe("retried");
  expect(second.options).toEqual(after.variants.map((v) => ({ id: v.id, letter: v.letter, metrics: v.metrics })));
  // Every frame went through the bus's schema check (publish throws on a refused event).
  expect(frames.every((f) => DaemonEventSchema.safeParse(f.event).success)).toBe(true);
});
