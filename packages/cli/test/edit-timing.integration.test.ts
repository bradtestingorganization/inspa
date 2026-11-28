/**
 * Integration tests for edit timing (#1372), scoped mode on the step (#1370) and the selection
 * warm-up (#1371): the real Inspa server, the real runEdit job, core sessions and the FakeAgent,
 * on a temp git copy of examples/ledgerly.
 *
 * The CI budget for Inspa's own overhead around the agent is measured by e2e/perf.spec.ts
 * (`editOverhead` in e2e/perf-budgets.json, next to the #742 budgets); the last test here keeps
 * that budget and the number it is computed from in step with core.
 */
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_WIDER_HINT, FakeAgent, firstJsxLine, inspaOverheadMs, timingParts, timingTotalMs, type AgentAdapter, type EditTiming, type SessionPrimer } from "@inspa/core";
import { createSessionState, run, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const TABLE = "src/billing/InvoiceTable.tsx";

let dir: string;
let server: InspaServer | undefined;
let line: number;

const read = (f: string) => readFileSync(join(dir, f), "utf8");
const invoicesRepo = useLedgerlyRepo("inspa-edit-timing-");

async function serve(agent: AgentAdapter = new FakeAgent()) {
  const session = createSessionState(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent, session },
    api: async (req, res) => session.handle(req, res),
  });
}

beforeEach(() => {
  dir = invoicesRepo();
  line = firstJsxLine(read(TABLE));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });
const post = (path: string, body: unknown = {}) => fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
const put = (path: string, body: unknown) => fetch(new URL(path, server!.url), { method: "PUT", headers: headers(), body: JSON.stringify(body) });
const selection = () => ({ src: `${TABLE}:${line}:5`, component: "InvoiceTable" });

interface Step {
  n: number;
  kind: string;
  prompt?: string;
  summary?: string;
  model?: string;
  timing?: EditTiming;
}
async function steps(): Promise<Step[]> {
  const res = await fetch(new URL("/api/session", server!.url), { headers: headers() });
  return ((await res.json()) as { session: { steps: Step[] } | null }).session?.steps ?? [];
}
const reloaded = async () => ((await (await post("/api/timing/reloaded")).json()) as { ok: boolean; recorded: boolean }).recorded;

async function edit(prompt: string) {
  const res = await post("/api/edit", { selection: selection(), prompt });
  expect(res.status).toBe(200);
  return (await steps()).at(-1)!;
}

describe("edit timing on the session step (#1372)", () => {
  it("an agent edit's step says when it was queued, when the agent started, wrote and finished, when Inspa was done, the model and the mode", async () => {
    await serve();
    const before = Date.now();
    const step = await edit("- padding: 4px");
    const t = step.timing!;
    expect(step.kind).toBe("prompt");
    expect(t).toMatchObject({ mode: "scoped", model: "fake" });
    expect(Date.parse(t.queuedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(t.queuedAt)).toBeLessThanOrEqual(Date.now());
    // In order: queued → agent started → first write → agent finished → step recorded.
    expect(t.agentStartedMs!).toBeGreaterThanOrEqual(0);
    expect(t.firstToolMs!).toBeGreaterThanOrEqual(t.agentStartedMs!);
    expect(t.firstWriteMs!).toBeGreaterThanOrEqual(t.firstToolMs!);
    expect(t.agentFinishedMs!).toBeGreaterThanOrEqual(t.firstWriteMs!);
    expect(t.doneMs!).toBeGreaterThanOrEqual(t.agentFinishedMs!);
    expect(t.reloadMs).toBeUndefined();
    expect(timingParts(t).reduce((n, p) => n + p.ms, 0)).toBe(timingTotalMs(t));
    expect(inspaOverheadMs(t)!).toBeLessThanOrEqual(t.doneMs!);
  });

  it("the hot reload the UI reports lands on the edit it follows: once, and only after that edit wrote", async () => {
    await serve();
    // Nothing to attach a reload to yet.
    expect(await reloaded()).toBe(false);
    const t = (await edit("- padding: 4px")).timing!;
    expect(await reloaded()).toBe(true);
    const seen = (await steps()).at(-1)!.timing!;
    expect(seen.reloadMs!).toBeGreaterThanOrEqual(t.doneMs!);
    expect(timingTotalMs(seen)).toBe(seen.reloadMs);
    // A second report (another frame, a later reload) does not move it.
    expect(await reloaded()).toBe(false);
    expect((await steps()).at(-1)!.timing!.reloadMs).toBe(seen.reloadMs);
    expect((await fetch(new URL("/api/timing/reloaded", server!.url), { headers: headers() })).status).toBe(405);
  });

  it("a reload seen while the agent is still working is kept for the step it will make", async () => {
    let seenDuringRun: boolean | undefined;
    const base = new FakeAgent();
    const agent: AgentAdapter = {
      name: "fake",
      model: "fake",
      async run(task, opts) {
        const result = await base.run(task, opts); // the file is written: Vite hot-reloads it now
        await new Promise((r) => setTimeout(r, 20));
        seenDuringRun = await reloaded();
        await new Promise((r) => setTimeout(r, 40));
        return result;
      },
    };
    await serve(agent);
    const t = (await edit("- padding: 4px")).timing!;
    // Not on a step yet when it was reported, so the answer was "not recorded"; it is on the step now.
    expect(seenDuringRun).toBe(false);
    expect(t.reloadMs!).toBeGreaterThanOrEqual(t.firstWriteMs!);
    expect(t.reloadMs!).toBeLessThan(t.agentFinishedMs!);
    // Already on screen when the agent finished: the last part is only Inspa recording the step.
    expect(timingParts(t).find((p) => p.key === "reload")!.ms).toBe(t.doneMs! - t.agentFinishedMs!);
  });

  it("a direct edit (text, no agent) is timed as direct", async () => {
    await serve();
    const lines = read(TABLE).split(/\r?\n/);
    const needle = '<th scope="col">Customer</th>';
    const i = lines.findIndex((l) => l.includes(needle));
    const res = await post("/api/text-edit", { src: `${TABLE}:${i + 1}:${lines[i]!.indexOf(needle) + 1}`, text: "Client" });
    expect(res.status).toBe(200);
    const step = (await steps()).at(-1)!;
    expect(step.kind).toBe("text");
    expect(step.timing).toMatchObject({ mode: "direct" });
    expect(step.timing!.model).toBeUndefined();
    expect(step.timing!.agentStartedMs).toBeUndefined();
    expect(step.timing!.doneMs!).toBeGreaterThanOrEqual(step.timing!.firstWriteMs!);
    expect(inspaOverheadMs(step.timing!)).toBe(step.timing!.doneMs);
    expect(await reloaded()).toBe(true);
  });

  it("an edit that needed a wider search says so on its step (#1370)", async () => {
    await serve();
    const step = await edit(`- padding: 4px\n${FAKE_WIDER_HINT}`);
    expect(step.timing).toMatchObject({ mode: "open", widened: true });
    expect(step.summary).toContain("Needed a wider search");
  });

  it("`inspa doctor --timings` prints the last edits of the project as a table", async () => {
    await serve();
    await edit("- padding: 4px");
    await edit("- padding: 8px");
    let out = "";
    const code = await run(["doctor", "--timings"], { out: (t) => (out += t), err: (t) => (out += t) }, dir);
    expect(code).toBe(0);
    const lines = out.split("\n");
    expect(lines[0]).toBe("Inspa edit timings (last 20)");
    expect(lines[2]).toMatch(/^When\s+Mode\s+Model\s+Total\s+Start\s+Reading\s+Writing\s+Reload\s+Inspa\s+Change$/);
    // Newest first.
    expect(lines[4]).toMatch(/\sscoped\s+fake\s.*- padding: 8px$/);
    expect(lines[5]).toMatch(/\sscoped\s+fake\s.*- padding: 4px$/);
    await expect(run(["--timings"], { out: () => undefined, err: (t) => (out += t) }, dir)).resolves.toBe(1);
    expect(out).toContain("--timings only works with `inspa doctor`");
  });
});

describe("the selection starts the edit agent (#1371)", () => {
  it("PUT /api/selection tells the agent to get ready, with the project's components as its primer; so does a finished edit", async () => {
    const prepared: Array<{ cwd: string; primer?: SessionPrimer }> = [];
    const base = new FakeAgent();
    const agent: AgentAdapter = {
      name: "fake",
      run: (task, opts) => base.run(task, opts),
      prepare: (o) => void prepared.push({ cwd: o.cwd, ...(o.primer ? { primer: o.primer() } : {}) }),
    };
    await serve(agent);
    expect((await put("/api/selection", { src: `${TABLE}:${line}:5`, component: "InvoiceTable" })).status).toBe(200);
    expect(prepared).toHaveLength(1);
    expect(prepared[0]!.cwd).toBe(dir);
    expect(prepared[0]!.primer!.components!.map((c) => c.name)).toContain("Button");
    // Clearing the selection starts nothing.
    expect((await put("/api/selection", null)).status).toBe(200);
    expect(prepared).toHaveLength(1);
    // After an edit the designer is likely to send another: the agent is kept ready.
    await edit("- padding: 4px");
    expect(prepared).toHaveLength(2);
  });
});

describe("the edit-overhead budget (#1372, next to the #742 budgets)", () => {
  // The budget itself is measured by e2e/perf.spec.ts (warm-up, 40 samples, p95; the median of three rounds, no retry), like the other
  // speed budgets: a unit run shares its machine with every other test file, which is too noisy to time 500 ms.
  // This keeps the two ends honest: the budget is there and enforced, and the number the spec computes from a
  // step's timing is core's `inspaOverheadMs`.
  it("is in e2e/perf-budgets.json at 500 ms, enforced, and is what a step's timing gives", async () => {
    const config = JSON.parse(readFileSync(fileURLToPath(new URL("../../../e2e/perf-budgets.json", import.meta.url)), "utf8")) as {
      budgets: Record<string, { label: string; p95: number; enforce?: boolean }>;
    };
    const budget = config.budgets.editOverhead!;
    expect(budget.p95).toBe(500);
    expect(budget.enforce).not.toBe(false);
    const spec = readFileSync(fileURLToPath(new URL("../../../e2e/perf.spec.ts", import.meta.url)), "utf8");
    expect(spec).toContain('metric("editOverhead", ');
    expect(spec).toContain("t.doneMs - (t.agentFinishedMs - t.agentStartedMs)");

    await serve();
    const t = (await edit("- padding: 4px")).timing!;
    expect(inspaOverheadMs(t)).toBe(t.doneMs! - (t.agentFinishedMs! - t.agentStartedMs!));
    expect(inspaOverheadMs(t)!).toBeGreaterThan(0);
  });
});
