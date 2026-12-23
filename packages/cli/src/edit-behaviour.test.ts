// Visual only (#239) through the product: `POST /api/edit` with the fake agent, a real design session and real git,
// then `POST /api/session/handoff`. A fake edit that adds a sort (`fake:sort`, core's agent/fake.ts) is held for
// approval (reason "behaviour", the #142 path) while Visual only is on; approved, it lands a step with
// `behaviourChange`, and the hand-off PR body marks that step "Behaviour change". With `visualOnly: false` it lands at
// once, still flagged. The fake agent's usual edit (an inline style and its `data-inspa-edit` marker) lands a step
// with no flag.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import { FakeAgent, type CommandRunner, writeAgentControls } from "@inspa/core";
import { createVariantsApi, type VariantsApi } from "./api.js";
import { createEditApi } from "./edit-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const TABLE = `import React from "react";

export function InvoiceTable({ invoices }: { invoices: Array<{ id: string; customer: string; overdue?: boolean }> }) {
  return (
    <table className="invoice-table">
      <tbody>
        {invoices.map((inv) => (
          <tr key={inv.id} className="row">
            <td>{inv.customer}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
`;
const REL = "src/InvoiceTable.tsx";
const ROW = { src: `${REL}:8:11`, component: "InvoiceTable", tag: "tr" };
const TABLE_EL = { src: `${REL}:5:5`, component: "InvoiceTable", tag: "table" };

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
/** Real git, no `gh`: the hand-off makes its branch and lists the manual steps, with the PR body in them. */
const runner: CommandRunner = async (cmd, args, o) => (cmd === "gh" ? { code: 127, stdout: "", stderr: "spawn gh ENOENT" } : core.defaultRunner(cmd, args, o));

type Step = { n: number; kind: string; prompt?: string; behaviourChange?: { reasons: string[] } };

let dir: string;
let repo: string;
let server: Server;
let base: string;
let state: SessionState;
let variants: VariantsApi;

const post = async (p: string, body: unknown) => {
  const res = await fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const steps = async () => ((await (await fetch(`${base}/api/session`)).json()) as { session: { steps: Step[] } }).session.steps;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-edit-behaviour-"));
  repo = path.join(dir, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, REL), TABLE);
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  writeAgentControls(repo, { visualOnly: true, approval: { maxFiles: 5 } });
  state = createSessionState(repo, { resume: false });
  const agent = new FakeAgent();
  const handle = createEditApi({ root: repo, agent: () => agent, session: state });
  variants = createVariantsApi({
    root: repo,
    beforeUrl: "http://localhost:5173/",
    session: state,
    basePreview: async () => ({ url: "http://localhost:6000/", stop: async () => undefined }),
    sessionHandoff: (x, o) => core.handoffSession(x, { ...o, run: runner, screenshot: async () => undefined, gh: false }),
  });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/api/session/handoff") return void variants.handle(req, res);
    if (!handle(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await variants?.close();
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("Visual only: a behaviour change is flagged on the step and in the hand-off (#239)", () => {
  it("a fake edit that adds a sort is held, then flagged once approved; the fake agent's usual edit lands unflagged", async () => {
    const visual = await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" });
    expect(visual.status).toBe(200);
    expect(visual.body).toMatchObject({ ok: true, files: [REL] });
    expect(visual.body["needsApproval"]).toBeUndefined();
    const tinted = await readFile(path.join(repo, REL), "utf8");

    // Visual only is on by default: the sort is held for approval, and the file stays as the first edit left it.
    const sorted = await post("/api/edit", { selection: ROW, prompt: "overdue rows first fake:sort" });
    expect(sorted.status).toBe(200);
    expect(sorted.body).toMatchObject({ ok: true, files: [REL], needsApproval: { reasons: ["behaviour"] } });
    expect(sorted.body["message"]).toContain(
      "Held for your approval before it lands: it changes how the app behaves, and Visual only is on: src/InvoiceTable.tsx: sorting/logic",
    );
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(tinted);
    expect(await steps()).toHaveLength(2);
    const held = ((await (await fetch(`${base}/api/runs/held`)).json()) as { runs: Array<{ id: string; reasons: string[] }> }).runs;
    expect(held).toEqual([expect.objectContaining({ id: (sorted.body["needsApproval"] as { id: string }).id, reasons: ["behaviour"] })]);

    const ok = await post("/api/runs/approve", { id: held[0]!.id });
    expect(ok).toMatchObject({ status: 200, body: { ok: true } });
    expect(await readFile(path.join(repo, REL), "utf8")).toContain("const fakeOverdueFirst = ");

    // The steps: the first carries no flag, the second names the sort.
    const [, one, two] = await steps();
    expect(one).toMatchObject({ n: 1, kind: "prompt", prompt: "tint the table" });
    expect(one!.behaviourChange).toBeUndefined();
    expect(two).toMatchObject({ n: 2, kind: "prompt", prompt: "overdue rows first fake:sort" });
    expect(two!.behaviourChange!.reasons).toEqual([expect.stringMatching(/^src\/InvoiceTable\.tsx: sorting\/logic: "const fakeOverdueFirst = /)]);

    // The hand-off PR body (in the manual steps: no remote, no gh) marks step 2 only, and says so at the top.
    const handed = await post("/api/session/handoff", { notes: "overdue first" });
    expect(handed.status).toBe(200);
    const handoff = handed.body["handoff"] as { manualSteps: string; steps: Array<{ n: number; behaviourChange?: { reasons: string[] } }> };
    expect(handoff.steps.map((x) => [x.n, !!x.behaviourChange])).toEqual([
      [1, false],
      [2, true],
    ]);
    const body = handoff.manualSteps;
    expect(body).toContain("**Behaviour change** in 1 of 2 steps");
    expect(body).toMatch(
      /2\. overdue rows first fake:sort\n {3}- \*\*Behaviour change\*\*: src\/InvoiceTable\.tsx: sorting\/logic: "const fakeOverdueFirst = /,
    );
    expect(body.match(/- \*\*Behaviour change\*\*/g)).toHaveLength(1);
  });

  it("History (#879): a landed run is a turn with its run id; a skipped sort stays as a skipped change that Run it now starts again", async () => {
    const tint = await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table", route: "/invoices" });
    expect(tint.status).toBe(200);
    const sorted = await post("/api/edit", { selection: ROW, prompt: "overdue rows first fake:sort", route: "/invoices" });
    const id = (sorted.body["needsApproval"] as { id: string }).id;
    expect((await post("/api/runs/reject", { id })).status).toBe(200);

    type H = {
      counts: { entries: number; changes: number };
      days: Array<{ entries: Array<{ id: string; kind: string; steps: number[]; changes: Array<Record<string, unknown>> }> }>;
    };
    const h = (await (await fetch(`${base}/api/session/history`)).json()) as H;
    const [skippedTurn, landedTurn] = h.days.flatMap((d) => d.entries);
    expect(h.counts).toEqual({ entries: 2, changes: 1 });
    expect(landedTurn).toMatchObject({ kind: "prompt", steps: [1], changes: [{ step: 1, status: "landed", file: REL, behaviourChange: false }] });
    expect(landedTurn!.id).toMatch(/^r/);
    expect(skippedTurn).toMatchObject({ id: `r${id}`, kind: "prompt", steps: [] });
    const skipped = skippedTurn!.changes[0]!;
    expect(skipped).toMatchObject({ status: "skipped", behaviourChange: true, files: [REL] });
    expect(skipped["rerun"]).toEqual({ prompt: "overdue rows first fake:sort", src: ROW.src, component: "InvoiceTable", route: "/invoices" });

    // Run it now: a new run with the same target (held again, as Visual only is on).
    const rerun = skipped["rerun"] as { prompt: string; src: string; component: string; route: string };
    const again = await post("/api/edit", { selection: { src: rerun.src, component: rerun.component, tag: "tr" }, prompt: rerun.prompt, route: rerun.route });
    expect(again.body).toMatchObject({ ok: true, needsApproval: { reasons: ["behaviour"] } });
    expect((again.body["needsApproval"] as { id: string }).id).not.toBe(id);
  });

  it("a step held by Ask first (#142) keeps its flag once approved, on the step and in the hand-off", async () => {
    await mkdir(path.join(repo, ".inspa"), { recursive: true });
    await writeFile(path.join(repo, ".inspa", "controls.json"), JSON.stringify({ visualOnly: true, approval: { maxFiles: 0 } }));

    const held = await post("/api/edit", { selection: ROW, prompt: "overdue rows first fake:sort" });
    expect(held.status).toBe(200);
    const needs = held.body["needsApproval"] as { id: string; reasons: string[] } | undefined;
    expect(needs).toMatchObject({ reasons: ["files", "behaviour"] });
    expect(held.body["message"]).toContain("Held for your approval");
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(TABLE);

    const ok = await post("/api/runs/approve", { id: needs!.id });
    expect(ok).toMatchObject({ status: 200, body: { ok: true, id: needs!.id } });
    expect(await readFile(path.join(repo, REL), "utf8")).toContain("const fakeOverdueFirst = ");

    const last = (await steps()).at(-1)!;
    expect(last).toMatchObject({ kind: "prompt", prompt: "overdue rows first fake:sort" });
    expect(last.behaviourChange!.reasons).toEqual([expect.stringMatching(/^src\/InvoiceTable\.tsx: sorting\/logic: "const fakeOverdueFirst = /)]);

    const handed = await post("/api/session/handoff", {});
    expect(handed.status).toBe(200);
    const body = (handed.body["handoff"] as { manualSteps: string }).manualSteps;
    expect(body).toContain("**Behaviour change** in 1 of 1 step");
    expect(body).toMatch(/1\. overdue rows first fake:sort\n {3}- \*\*Behaviour change\*\*: src\/InvoiceTable\.tsx: sorting\/logic: /);
  });

  it("with visualOnly off, the sort lands at once and is still flagged", async () => {
    await mkdir(path.join(repo, ".inspa"), { recursive: true });
    await writeFile(path.join(repo, ".inspa", "controls.json"), JSON.stringify({ visualOnly: false }));

    const sorted = await post("/api/edit", { selection: ROW, prompt: "overdue rows first fake:sort" });
    expect(sorted.status).toBe(200);
    expect(sorted.body).toMatchObject({ ok: true, files: [REL] });
    expect(sorted.body["needsApproval"]).toBeUndefined();
    expect(await readFile(path.join(repo, REL), "utf8")).toContain("const fakeOverdueFirst = ");
    const last = (await steps()).at(-1)!;
    expect(last.behaviourChange!.reasons).toEqual([expect.stringMatching(/^src\/InvoiceTable\.tsx: sorting\/logic: /)]);
    const handed = await post("/api/session/handoff", {});
    expect((handed.body["handoff"] as { manualSteps: string }).manualSteps).toContain("**Behaviour change** in 1 of 1 step");
  });

  it("a session of visual edits only hands off with no flag", async () => {
    expect((await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" })).status).toBe(200);
    const handed = await post("/api/session/handoff", {});
    expect(handed.status).toBe(200);
    expect((handed.body["handoff"] as { manualSteps: string }).manualSteps).not.toContain("Behaviour change");
  });
});
