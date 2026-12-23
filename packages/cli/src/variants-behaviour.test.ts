// Visual only (#239) for options, through the product: `POST /api/variants` with the fake agent and real git, then
// `POST /api/handoff` (the single-prompt hand-off of one option) or `POST /api/variants/continue` and
// `POST /api/session/handoff`. An option made with `fake:sort` (core's agent/fake.ts) adds a sort, so it carries
// `behaviourChange`; its hand-off PR body says "Behaviour change" first. With Visual only on (the default) a pick of
// it is held for approval (reason "behaviour", `POST /api/runs/approve`), and once approved the session step keeps
// the flag. The fake agent's usual edit (an inline style and its `data-inspa-edit` marker) is visual and has no flag.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import { FakeAgent, type CommandRunner } from "@inspa/core";
import { createVariantsApi, type VariantsApi } from "./api.js";
import { createEditApi } from "./edit-api.js";
import { Thread } from "./thread.js";
import { createSessionState, type SessionState } from "./session-state.js";
import { tool as pickOption } from "./mcp/tools/pick-variant.js";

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
const SORT_REASON = /^src\/InvoiceTable\.tsx: sorting\/logic: "const fakeOverdueFirst = /;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
/** Real git, no `gh`: a hand-off makes its branch and lists the manual steps, with the PR body in them. */
const runner: CommandRunner = async (cmd, args, o) => (cmd === "gh" ? { code: 127, stdout: "", stderr: "spawn gh ENOENT" } : core.defaultRunner(cmd, args, o));

type Option = { id: string; letter: string; behaviourChange?: { reasons: string[] } };
type Step = { n: number; kind: string; prompt?: string; behaviourChange?: { reasons: string[] } };

let dir: string;
let repo: string;
let server: Server;
let base: string;
let state: SessionState;
let chats: Thread;
let variants: VariantsApi;

const post = async (p: string, body: unknown) => {
  const res = await fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const steps = async () => ((await (await fetch(`${base}/api/session`)).json()) as { session: { steps: Step[] } }).session.steps;
const manualSteps = (body: Record<string, unknown>) => (body["handoff"] as { manualSteps: string }).manualSteps;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-variants-behaviour-"));
  repo = path.join(dir, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, REL), TABLE);
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  core.writeAgentControls(repo, { visualOnly: true });
  state = createSessionState(repo, { resume: false });
  const agent = new FakeAgent();
  chats = new Thread(repo);
  variants = createVariantsApi({
    root: repo,
    chats,
    agent: () => agent,
    beforeUrl: "http://localhost:5173/",
    session: state,
    // No real dev servers or browsers.
    startDevServer: async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => undefined }),
    basePreview: async () => ({ url: "http://localhost:6000/", stop: async () => undefined }),
    handoff: (req) => core.handoff({ ...req, run: runner, screenshot: async () => [], gh: false }),
    sessionHandoff: (x, o) => core.handoffSession(x, { ...o, run: runner, screenshot: async () => undefined, gh: false }),
  });
  // The edit API answers `/api/runs/*` (Ask first, #142): approving a held pick goes through it.
  const edits = createEditApi({ root: repo, agent: () => agent, session: state, chats });
  server = createServer((req, res) => {
    // The variants API reads a request's body, so `/api/runs/*` goes straight to the edit API.
    const at = new URL(req.url ?? "/", "http://x").pathname;
    if (at.startsWith("/api/runs/")) return void (edits(req, res, at) || res.writeHead(404).end());
    void variants.handle(req, res).then((handled) => {
      if (!handled && !state.handle(req, res)) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await variants?.close();
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("options are a message in a chat", () => {
  it("offers them, names a chat that can't take them, and keeps the pick once it is approved", async () => {
    const before = await post("/api/variants", { selection: ROW, prompt: "x", n: 1, chat: "c0123456789ab" });
    expect(before.status).toBe(404);
    const made = await post("/api/variants", { selection: ROW, prompt: "overdue rows first fake:sort", n: 2 });
    const id = made.body["chat"] as string;
    const saved = () => new Thread(repo).publicChat(id, state.current());
    expect(saved().messages[0]).toMatchObject({
      status: "done",
      files: [],
      options: [
        { letter: "a", files: [REL] },
        { letter: "b", files: [REL] },
      ],
    });
    expect(saved().kept).toBeUndefined();

    const cont = await post("/api/variants/continue", { id: (made.body["variants"] as Option[])[1]!.id, holdForApproval: true, route: "/invoices" });
    expect(saved()).toMatchObject({ status: "waiting", pages: [], messages: [{ kept: "b", files: [REL] }] });
    await post("/api/runs/approve", { id: (cont.body["needsApproval"] as { id: string }).id });
    expect(saved()).toMatchObject({
      status: "done",
      kept: { letter: "b" },
      pages: [{ route: "/invoices" }],
      messages: [{ step: 1, approval: { decision: "approved" } }],
    });
  });

  it("a set that can't be made is a message that failed, and a bad request is none", async () => {
    expect((await post("/api/variants", { selection: ROW, prompt: "x", n: 99 })).status).toBe(400);
    expect(chats.list(state.current())).toEqual([]);
    expect((await post("/api/variants", { selection: ROW, prompt: "x", directions: [] })).status).toBe(400);
    expect(chats.list(state.current())).toMatchObject([{ status: "error", prompt: "x" }]);
  });

  it("Stop ends the set being made: a stopped message, with nothing to pick", async () => {
    const make = post("/api/variants", { prompt: "calmer rows", n: 2, selection: ROW });
    await expect.poll(() => chats.entries().length).toBe(1);
    expect((await post("/api/variants/cancel", {})).body).toMatchObject({ cancelled: true });
    expect((await make).status).toBe(499);
    expect(chats.entries()[0]).toMatchObject({ reason: "cancelled" });
  });
});

describe("Visual only: options carry the Behaviour change flag to their hand-off and to a pick (#239)", () => {
  it("a fake:sort option is flagged, and its single-prompt hand-off PR body says Behaviour change first", async () => {
    const made = await post("/api/variants", { selection: ROW, prompt: "overdue rows first fake:sort", n: 2 });
    expect(made.status).toBe(200);
    const options = made.body["variants"] as Option[];
    expect(options).toHaveLength(2);
    for (const o of options) expect(o.behaviourChange!.reasons).toEqual([expect.stringMatching(SORT_REASON)]);

    const handed = await post("/api/handoff", { id: options[1]!.id });
    expect(handed.status).toBe(200);
    expect(manualSteps(handed.body)).toMatch(
      /## Design handoff from Inspa\n\n\*\*Behaviour change\*\*: src\/InvoiceTable\.tsx: sorting\/logic: "const fakeOverdueFirst = [^\n]*\. Review it as code, not only how it looks\.\n\n\*\*Prompt\*\*/,
    );
  });

  it("a visual option has no flag, and its hand-off PR body none", async () => {
    const made = await post("/api/variants", { selection: TABLE_EL, prompt: "tint the table", n: 1 });
    expect(made.status).toBe(200);
    const [only] = made.body["variants"] as Option[];
    expect(only!.behaviourChange).toBeUndefined();

    const handed = await post("/api/handoff", { id: only!.id });
    expect(handed.status).toBe(200);
    const body = manualSteps(handed.body);
    expect(body).toContain("## Design handoff from Inspa");
    expect(body).not.toContain("Behaviour change");
  });

  it("continuing with a fake:sort option is held for approval; approved, it lands a flagged variant step the hand-off names", async () => {
    const made = await post("/api/variants", { selection: ROW, prompt: "overdue rows first fake:sort", n: 2 });
    expect(made.status).toBe(200);
    const picked = (made.body["variants"] as Option[])[0]!;
    const cont = await post("/api/variants/continue", { id: picked.id, notes: "A reads best", holdForApproval: true });
    expect(cont.status).toBe(200);
    // Visual only is on by default: no step yet, the file as it was, every option removed; the note is kept.
    expect(cont.body).toMatchObject({
      ok: true,
      needsApproval: { reasons: ["behaviour"] },
      note: { text: expect.stringMatching(/^Picked option A.*: A reads best$/) },
    });
    expect(cont.body["step"]).toBeUndefined();
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(TABLE);
    expect(await steps()).toHaveLength(1);
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
    expect((await (await fetch(`${base}/api/variants`)).json()) as { variants: unknown[] }).toMatchObject({ variants: [] });
    const needs = cont.body["needsApproval"] as { id: string };
    const held = ((await (await fetch(`${base}/api/runs/held`)).json()) as { runs: Array<{ id: string; reasons: string[]; files: string[]; summary: string }> })
      .runs;
    expect(held).toEqual([expect.objectContaining({ id: needs.id, reasons: ["behaviour"], files: [REL] })]);
    expect(held[0]!.summary).toMatch(
      /^option A[^\n]*\n\nHeld for your approval before it lands: it changes how the app behaves, and Visual only is on: src\/InvoiceTable\.tsx: sorting\/logic/,
    );

    const ok = await post("/api/runs/approve", { id: needs.id });
    expect(ok).toMatchObject({ status: 200, body: { ok: true, id: needs.id, files: [REL], step: 1 } });
    expect(await readFile(path.join(repo, REL), "utf8")).toContain("const fakeOverdueFirst = ");

    const last = (await steps()).at(-1)!;
    expect(last).toMatchObject({ n: 1, kind: "variant", prompt: "overdue rows first fake:sort" });
    expect(last.behaviourChange!.reasons).toEqual([expect.stringMatching(SORT_REASON)]);

    const handed = await post("/api/session/handoff", {});
    expect(handed.status).toBe(200);
    const body = manualSteps(handed.body);
    expect(body).toContain("**Behaviour change** in 1 of 1 step");
    expect(body).toMatch(/1\. overdue rows first fake:sort[^\n]*\n {3}- \*\*Behaviour change\*\*: src\/InvoiceTable\.tsx: sorting\/logic: /);
  });

  it("without holdForApproval (a client that reads only `step`), the fake:sort pick lands at once, still flagged", async () => {
    const made = await post("/api/variants", { selection: ROW, prompt: "overdue rows first fake:sort", n: 2 });
    expect(made.status).toBe(200);
    const cont = await post("/api/variants/continue", { id: (made.body["variants"] as Option[])[0]!.id });
    expect(cont).toMatchObject({ status: 200, body: { ok: true, step: { n: 1, kind: "variant" } } });
    expect(cont.body["needsApproval"]).toBeUndefined();
    expect(await readFile(path.join(repo, REL), "utf8")).toContain("const fakeOverdueFirst = ");
    expect((await steps()).at(-1)!.behaviourChange!.reasons).toEqual([expect.stringMatching(SORT_REASON)]);
    expect(((await (await fetch(`${base}/api/runs/held`)).json()) as { runs: unknown[] }).runs).toEqual([]);
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
  });

  it("refuses a holdForApproval that is not a boolean (400), keeping the options", async () => {
    const made = await post("/api/variants", { selection: ROW, prompt: "overdue rows first fake:sort", n: 1 });
    expect(made.status).toBe(200);
    const cont = await post("/api/variants/continue", { id: (made.body["variants"] as Option[])[0]!.id, holdForApproval: "yes" });
    expect(cont.status).toBe(400);
    expect(((await (await fetch(`${base}/api/variants`)).json()) as { variants: unknown[] }).variants).toHaveLength(1);
  });

  it("with visualOnly: false, the fake:sort pick lands at once, still flagged", async () => {
    await mkdir(path.join(repo, ".inspa"), { recursive: true });
    await writeFile(path.join(repo, ".inspa", "controls.json"), JSON.stringify({ visualOnly: false }));
    const made = await post("/api/variants", { selection: ROW, prompt: "overdue rows first fake:sort", n: 2 });
    expect(made.status).toBe(200);
    const cont = await post("/api/variants/continue", { id: (made.body["variants"] as Option[])[1]!.id, holdForApproval: true });
    expect(cont).toMatchObject({ status: 200, body: { ok: true, step: { n: 1, kind: "variant" } } });
    expect(cont.body["needsApproval"]).toBeUndefined();
    expect(await readFile(path.join(repo, REL), "utf8")).toContain("const fakeOverdueFirst = ");
    expect((await steps()).at(-1)!.behaviourChange!.reasons).toEqual([expect.stringMatching(SORT_REASON)]);
    expect(((await (await fetch(`${base}/api/runs/held`)).json()) as { runs: unknown[] }).runs).toEqual([]);
  });

  it("a visual pick is not held", async () => {
    const made = await post("/api/variants", { selection: TABLE_EL, prompt: "tint the table", n: 1 });
    expect(made.status).toBe(200);
    const cont = await post("/api/variants/continue", { id: (made.body["variants"] as Option[])[0]!.id, holdForApproval: true });
    expect(cont).toMatchObject({ status: 200, body: { ok: true, step: { n: 1, kind: "variant" } } });
    expect(cont.body["needsApproval"]).toBeUndefined();
    expect((await steps()).at(-1)!.behaviourChange).toBeUndefined();
  });

  it("a held pick that clashes with hand edits holds nothing (409) and keeps the options", async () => {
    const made = await post("/api/variants", { selection: ROW, prompt: "overdue rows first fake:sort", n: 1 });
    expect(made.status).toBe(200);
    // The option changes the <tr> line and adds a line at the end; a hand edit of the same <tr> line clashes.
    await writeFile(path.join(repo, REL), TABLE.replace('className="row"', 'className="row hand"'));
    const cont = await post("/api/variants/continue", { id: (made.body["variants"] as Option[])[0]!.id, holdForApproval: true });
    expect(cont).toMatchObject({ status: 409, body: { reason: "conflict", files: [REL] } });
    expect(((await (await fetch(`${base}/api/runs/held`)).json()) as { runs: unknown[] }).runs).toEqual([]);
    expect(((await (await fetch(`${base}/api/variants`)).json()) as { variants: unknown[] }).variants).toHaveLength(1);
  });
});

describe("Ask first: a pick is held under the same rules as an agent run (#848)", () => {
  const DEP = "inspa-fake-dep";
  const deps = async () => (JSON.parse(await readFile(path.join(repo, "package.json"), "utf8")) as { dependencies?: Record<string, string> }).dependencies;

  beforeEach(async () => {
    core.writeAgentControls(repo, { approval: { newDependencies: true } });
    await writeFile(path.join(repo, "package.json"), `${JSON.stringify({ name: "app", private: true }, null, 2)}\n`);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "package.json");
  });

  it("continuing with an option that adds a dependency is held with reason dependency; approved, it lands the variant step", async () => {
    const made = await post("/api/variants", { selection: TABLE_EL, prompt: "tint the table fake:dep", n: 2 });
    expect(made.status).toBe(200);
    const picked = (made.body["variants"] as Option[])[1]!;
    const cont = await post("/api/variants/continue", { id: picked.id, holdForApproval: true });
    expect(cont.status).toBe(200);
    const needs = cont.body["needsApproval"] as { id: string; reasons: string[]; dependencies?: string[] };
    expect(needs.reasons).toContain("dependency");
    expect(needs.dependencies).toEqual([DEP]);
    expect(cont.body["step"]).toBeUndefined();
    expect(await deps()).toBeUndefined();
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(TABLE);

    const ok = await post("/api/runs/approve", { id: needs.id });
    expect(ok).toMatchObject({ status: 200, body: { ok: true, id: needs.id, step: 1 } });
    expect(await deps()).toEqual({ [DEP]: "1.0.0" });
    expect((await steps()).at(-1)).toMatchObject({ n: 1, kind: "variant", prompt: "tint the table fake:dep" });
  });

  it("continuing with an option that changes a locked element is held with reason locked; approved, it lands the variant step", async () => {
    const made = await post("/api/variants", { selection: TABLE_EL, prompt: "tint the table", n: 1 });
    expect(made.status).toBe(200);
    const picked = (made.body["variants"] as Option[])[0]!;
    // Lock the line the option changes, after the options are made (a locked selection is refused up front).
    const branch = git(repo, "branch", "--list", "--format=%(refname:short)", "inspa/*").split("\n")[0]!;
    const hunk = /^@@ -(\d+)/m.exec(git(repo, "diff", "-U0", "HEAD", branch, "--", REL))!;
    const lock = `${REL}:${hunk[1]}`;
    core.writeAgentControls(repo, { locks: [lock] });

    const cont = await post("/api/variants/continue", { id: picked.id, holdForApproval: true });
    expect(cont.status).toBe(200);
    const needs = cont.body["needsApproval"] as { id: string; reasons: string[]; locked?: string[] };
    expect(needs).toMatchObject({ reasons: ["locked"], locked: [lock] });
    expect(cont.body["step"]).toBeUndefined();
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(TABLE);
    const held = ((await (await fetch(`${base}/api/runs/held`)).json()) as { runs: Array<{ id: string; reasons: string[]; locked?: string[] }> }).runs;
    expect(held).toEqual([expect.objectContaining({ id: needs.id, reasons: ["locked"], locked: [lock] })]);

    const ok = await post("/api/runs/approve", { id: needs.id });
    expect(ok).toMatchObject({ status: 200, body: { ok: true, id: needs.id, step: 1 } });
    expect(await readFile(path.join(repo, REL), "utf8")).not.toBe(TABLE);
    expect((await steps()).at(-1)).toMatchObject({ n: 1, kind: "variant", prompt: "tint the table" });
  });

  it("a lock on a line the option leaves alone does not hold it", async () => {
    const made = await post("/api/variants", { selection: TABLE_EL, prompt: "tint the table", n: 1 });
    expect(made.status).toBe(200);
    core.writeAgentControls(repo, { locks: [`${REL}:1`] });
    const cont = await post("/api/variants/continue", { id: (made.body["variants"] as Option[])[0]!.id, holdForApproval: true });
    expect(cont).toMatchObject({ status: 200, body: { ok: true, step: { n: 1, kind: "variant" } } });
    expect(cont.body["needsApproval"]).toBeUndefined();
  });

  it("MCP pick_option holds it and leaves the files untouched; POST /api/runs/approve lands it as the variant step", async () => {
    core.writeAgentControls(repo, { visualOnly: false });
    const made = await post("/api/variants", { selection: TABLE_EL, prompt: "tint the table fake:dep", n: 2 });
    expect(made.status).toBe(200);
    const branch = git(repo, "branch", "--list", "--format=%(refname:short)", "inspa/*").split("\n").sort()[0]!;
    const picked = await pickOption.run({ branch }, { root: repo });
    expect(picked.isError).toBeFalsy();
    const out = JSON.parse(picked.content[1]!.text!) as { needsApproval: { id: string; reasons: string[]; dependencies: string[] } };
    expect(out.needsApproval).toMatchObject({ reasons: ["dependency"], dependencies: [DEP] });
    expect(await deps()).toBeUndefined();
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(TABLE);

    const ok = await post("/api/runs/approve", { id: out.needsApproval.id });
    expect(ok).toMatchObject({ status: 200, body: { ok: true, id: out.needsApproval.id } });
    expect(ok.body["step"]).toEqual(expect.any(Number));
    expect(await deps()).toEqual({ [DEP]: "1.0.0" });
    expect((await steps()).at(-1)).toMatchObject({ kind: "variant" });
  });
});
