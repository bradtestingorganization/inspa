// Visual only (#239) for options, through the product: `POST /api/variants` with the fake agent and real git, then
// `POST /api/handoff` (the single-prompt hand-off of one option) or `POST /api/variants/continue` and
// `POST /api/session/handoff`. An option made with `fake:sort` (core's agent/fake.ts) adds a sort, so it carries
// `behaviourChange`; its hand-off PR body says "Behaviour change" first, and a pick keeps the flag on the session
// step. The fake agent's usual edit (an inline style and its `data-inspa-edit` marker) is visual and has no flag.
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
  state = createSessionState(repo, { resume: false });
  const agent = new FakeAgent();
  variants = createVariantsApi({
    root: repo,
    agent: () => agent,
    beforeUrl: "http://localhost:5173/",
    session: state,
    // No real dev servers or browsers.
    startDevServer: async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => undefined }),
    basePreview: async () => ({ url: "http://localhost:6000/", stop: async () => undefined }),
    handoff: (req) => core.handoff({ ...req, run: runner, screenshot: async () => [], gh: false }),
    sessionHandoff: (x, o) => core.handoffSession(x, { ...o, run: runner, screenshot: async () => undefined, gh: false }),
  });
  server = createServer((req, res) => {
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

  it("continuing with a fake:sort option lands a flagged step, and the session hand-off names it", async () => {
    const made = await post("/api/variants", { selection: ROW, prompt: "overdue rows first fake:sort", n: 2 });
    expect(made.status).toBe(200);
    const picked = (made.body["variants"] as Option[])[0]!;
    const cont = await post("/api/variants/continue", { id: picked.id });
    expect(cont).toMatchObject({ status: 200, body: { ok: true } });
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
});
