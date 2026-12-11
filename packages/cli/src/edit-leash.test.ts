// The run's leash per request (#1009, master doc › E10 Composer › CM-3e): `POST /api/edit` and `POST /api/variants`
// take `mode` ("ask" | "visual" | "auto", or `{ visualOnly?, approval?: { maxFiles? } }`). It holds that run only, over
// `.inspa/controls.json`, and is never written to disk. Through the product: the fake agent, a real design session
// and real git. `fake:sort` (core's agent/fake.ts) adds a sort, a behaviour change; the fake agent's usual edit (an
// inline style) is visual.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "@inspa/core";
import { createOptionsCommand, runEditCommand } from "@inspa/protocol";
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
const SORT = "overdue rows first fake:sort";
/** The project's own controls, as the designer saved them: Visual only on, the usual 5 files. */
const SAVED = `${JSON.stringify({ scope: "component", visualOnly: true, approval: { maxFiles: 5 } }, null, 2)}\n`;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

type Option = { id: string };
type Step = { n: number; kind: string; prompt?: string };

let dir: string;
let repo: string;
let server: Server;
let base: string;
let state: SessionState;
let variants: VariantsApi;

const controlsFile = () => path.join(repo, ".inspa", "controls.json");
const post = async (p: string, body: unknown) => {
  const res = await fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const steps = async () => ((await (await fetch(`${base}/api/session`)).json()) as { session: { steps: Step[] } }).session.steps;
const held = async () => ((await (await fetch(`${base}/api/runs/held`)).json()) as { runs: Array<{ id: string; reasons: string[] }> }).runs;
const source = () => readFile(path.join(repo, REL), "utf8");

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-edit-leash-"));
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
  await mkdir(path.join(repo, ".inspa"), { recursive: true });
  await writeFile(controlsFile(), SAVED);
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
  });
  const edits = createEditApi({ root: repo, agent: () => agent, session: state });
  server = createServer((req, res) => {
    const at = new URL(req.url ?? "/", "http://x").pathname;
    if (at === "/api/edit" || at.startsWith("/api/runs/")) return void (edits(req, res, at) || res.writeHead(404).end());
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

describe("POST /api/edit takes the run's leash as `mode` (#1009, CM-3e)", () => {
  it("mode auto: a behaviour change lands without needsApproval while controls.json says visualOnly, and the file is untouched", async () => {
    const before = await stat(controlsFile());
    const r = await post("/api/edit", { selection: ROW, prompt: SORT, mode: "auto" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, files: [REL] });
    expect(r.body["needsApproval"]).toBeUndefined();
    expect(await source()).toContain("const fakeOverdueFirst = ");
    expect((await steps()).at(-1)).toMatchObject({ kind: "prompt", prompt: SORT });
    expect(await held()).toEqual([]);
    expect(await readFile(controlsFile(), "utf8")).toBe(SAVED);
    expect((await stat(controlsFile())).mtimeMs).toBe(before.mtimeMs);
  });

  it("mode ask: every edit is held, a visual one too (reason files), and controls.json is unchanged", async () => {
    const r = await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table", mode: "ask" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, needsApproval: { reasons: ["files"], maxFiles: 0 } });
    expect(await source()).toBe(TABLE);
    expect(await steps()).toHaveLength(1);
    const runs = await held();
    expect(runs).toEqual([expect.objectContaining({ id: (r.body["needsApproval"] as { id: string }).id, reasons: ["files"] })]);
    // A behaviour change under Ask is held for both.
    await post("/api/runs/reject", { id: runs[0]!.id });
    const sort = await post("/api/edit", { selection: ROW, prompt: SORT, mode: "ask" });
    expect(sort.body).toMatchObject({ ok: true, needsApproval: { reasons: ["files", "behaviour"] } });
    expect(await readFile(controlsFile(), "utf8")).toBe(SAVED);
  });

  it("no mode: today's behaviour, from controls.json (a visual edit lands, a behaviour change is held)", async () => {
    const tint = await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" });
    expect(tint.body).toMatchObject({ ok: true, files: [REL] });
    expect(tint.body["needsApproval"]).toBeUndefined();
    const sort = await post("/api/edit", { selection: ROW, prompt: SORT });
    expect(sort.body).toMatchObject({ ok: true, needsApproval: { reasons: ["behaviour"], maxFiles: 5 } });
    expect(await readFile(controlsFile(), "utf8")).toBe(SAVED);
  });

  it("the leash is that run's only: an auto run, then a run with no mode, is held by the project's controls again", async () => {
    const auto = await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table", mode: "auto" });
    expect(auto.body["needsApproval"]).toBeUndefined();
    const plain = await post("/api/edit", { selection: ROW, prompt: SORT });
    expect(plain.body).toMatchObject({ ok: true, needsApproval: { reasons: ["behaviour"] } });
    expect(await readFile(controlsFile(), "utf8")).toBe(SAVED);
  });

  it("takes the controls' own shape: { visualOnly: false } lands the sort; { approval: { maxFiles: 0 } } holds a visual edit", async () => {
    const sort = await post("/api/edit", { selection: ROW, prompt: SORT, mode: { visualOnly: false } });
    expect(sort.body).toMatchObject({ ok: true, files: [REL] });
    expect(sort.body["needsApproval"]).toBeUndefined();
    const tint = await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table", mode: { approval: { maxFiles: 0 } } });
    expect(tint.body).toMatchObject({ ok: true, needsApproval: { reasons: ["files"], maxFiles: 0 } });
    expect(await readFile(controlsFile(), "utf8")).toBe(SAVED);
  });

  it("with no controls.json, mode auto still lands and writes no file", async () => {
    await rm(controlsFile());
    const r = await post("/api/edit", { selection: ROW, prompt: SORT, mode: "auto" });
    expect(r.body).toMatchObject({ ok: true, files: [REL] });
    expect(r.body["needsApproval"]).toBeUndefined();
    await expect(stat(controlsFile())).rejects.toThrow();
  });

  it("refuses a mode it doesn't know (400, nothing runs), as the protocol does", async () => {
    for (const mode of ["yolo", { visualOnly: "no" }, { approval: { maxFiles: -1 } }, { scope: "screen" }]) {
      const r = await post("/api/edit", { selection: ROW, prompt: SORT, mode });
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ ok: false, reason: "invalid-request", error: expect.stringContaining("mode") });
      expect(runEditCommand.request.safeParse({ selection: ROW, prompt: SORT, mode }).success).toBe(false);
    }
    expect(await source()).toBe(TABLE);
    for (const mode of ["ask", "visual", "auto", { visualOnly: true, approval: { maxFiles: 3 } }])
      expect(runEditCommand.request.safeParse({ selection: ROW, prompt: SORT, mode }).success).toBe(true);
  });
});

describe("POST /api/variants takes the run's leash as `mode`, and the pick is held by it (#1009, CM-3e)", () => {
  it("mode auto: picking a behaviour-change option lands at once while controls.json says visualOnly", async () => {
    const made = await post("/api/variants", { selection: ROW, prompt: SORT, n: 2, mode: "auto" });
    expect(made.status).toBe(200);
    const cont = await post("/api/variants/continue", { id: (made.body["variants"] as Option[])[0]!.id, holdForApproval: true });
    expect(cont).toMatchObject({ status: 200, body: { ok: true, step: { n: 1, kind: "variant" } } });
    expect(cont.body["needsApproval"]).toBeUndefined();
    expect(await source()).toContain("const fakeOverdueFirst = ");
    expect(await held()).toEqual([]);
    expect(await readFile(controlsFile(), "utf8")).toBe(SAVED);
  });

  it("mode ask: picking a visual option is held (reason files)", async () => {
    const made = await post("/api/variants", { selection: TABLE_EL, prompt: "tint the table", n: 1, mode: "ask" });
    expect(made.status).toBe(200);
    const cont = await post("/api/variants/continue", { id: (made.body["variants"] as Option[])[0]!.id, holdForApproval: true });
    expect(cont).toMatchObject({ status: 200, body: { ok: true, needsApproval: { reasons: ["files"], maxFiles: 0 } } });
    expect(await source()).toBe(TABLE);
    expect(await readFile(controlsFile(), "utf8")).toBe(SAVED);
  });

  it("no mode: the pick is held by controls.json as today; a later set without mode doesn't keep an earlier set's leash", async () => {
    await post("/api/variants", { selection: ROW, prompt: SORT, n: 1, mode: "auto" });
    const made = await post("/api/variants", { selection: ROW, prompt: SORT, n: 1 });
    const cont = await post("/api/variants/continue", { id: (made.body["variants"] as Option[])[0]!.id, holdForApproval: true });
    expect(cont).toMatchObject({ status: 200, body: { ok: true, needsApproval: { reasons: ["behaviour"], maxFiles: 5 } } });
    expect(await source()).toBe(TABLE);
  });

  it("refuses a mode it doesn't know (400), keeping no set", async () => {
    const r = await post("/api/variants", { selection: ROW, prompt: SORT, n: 1, mode: "yolo" });
    expect(r.status).toBe(400);
    expect(String(r.body["error"])).toContain("mode");
    expect(((await (await fetch(`${base}/api/variants`)).json()) as { variants: unknown[] }).variants).toEqual([]);
    expect(createOptionsCommand.request.safeParse({ selection: ROW, prompt: SORT, mode: "yolo" }).success).toBe(false);
    expect(createOptionsCommand.request.safeParse({ selection: ROW, prompt: SORT, mode: "auto" }).success).toBe(true);
  });
});
