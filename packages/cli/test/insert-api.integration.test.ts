/**
 * Integration tests for Insert from the Library (#339): `POST /api/insert` on the real Inspa
 * server with a design session, on a temp git copy of examples/ledgerly. No agent runs.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const PAGE = "src/billing/InvoicesPage.tsx";
const APP = "src/App.tsx";
const BUTTON = { name: "Button", file: "src/components/Button.tsx" };

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run for an insert");
  },
};

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");
/** `file:line:col` of the first `needle` in `file`. */
function loc(file: string, needle: string): string {
  const lines = read(file).split(/\r?\n/);
  const i = lines.findIndex((l) => l.includes(needle));
  return `${file}:${i + 1}:${lines[i]!.indexOf(needle) + 1}`;
}

// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-insert-api-");

beforeEach(async () => {
  dir = invoicesRepo();
  agentRuns = 0;
  const session = createSessionState(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent, session },
    api: async (req, res) => session.handle(req, res),
  });
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });
const post = (path: string, body: unknown = {}) => fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
const get = (path: string) => fetch(new URL(path, server!.url), { headers: headers() });

describe("insert API (#339)", () => {
  it("inserts a <Button> after the page header as an `insert` step; undo removes it", async () => {
    const original = read(PAGE);
    const target = loc(PAGE, "<PageHeader");
    const res = await post("/api/insert", { target, where: "after", component: BUTTON, props: { variant: "primary" }, children: "Button" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { src: string; imported: boolean; message: string; step: number; files: string[] };
    expect(body).toMatchObject({ ok: true, file: PAGE, files: [PAGE], imported: false, message: "Inserted <Button> after <PageHeader>", step: 1 });
    // InvoicesPage already imports Button: only the element is added, after the header's closing `/>`.
    expect(read(PAGE)).toBe(original.replace("        }\n      />\n", '        }\n      />\n      <Button variant="primary">Button</Button>\n'));
    expect(body.src).toBe(loc(PAGE, '<Button variant="primary">Button</Button>'));
    expect(agentRuns).toBe(0);
    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; prompt?: string; src?: string }> } };
    expect(s.session.steps[1]).toMatchObject({ kind: "insert", prompt: "Inserted <Button> after <PageHeader>", src: body.src });

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(PAGE)).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("adds the import when the file lacks it, wrapping a ternary branch in a fragment; undo removes both", async () => {
    const original = read(APP);
    const res = await post("/api/insert", { target: loc(APP, "<DashboardPage"), where: "after", component: BUTTON, children: "Button" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ imported: true });
    const code = read(APP);
    expect(code).toContain('import { Button } from "./components/Button.js";');
    expect(code).toContain(
      'path === "/dashboard" ? (\n          <>\n          <DashboardPage />\n          <Button>Button</Button>\n          </>\n        ) :',
    );
    expect((await post("/api/undo")).status).toBe(200);
    expect(read(APP)).toBe(original);
  });

  it("refuses what it can't do in place (the agent's job) and bad requests, changing nothing", async () => {
    const inside = await post("/api/insert", { target: loc(PAGE, "<PageHeader"), where: "inside", component: BUTTON });
    expect(inside.status).toBe(422);
    expect(await inside.json()).toMatchObject({ ok: false, reason: "inside" });
    const missing = await post("/api/insert", { target: `${PAGE}:1:1`, where: "after", component: BUTTON });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({ reason: "not-found" });
    expect((await post("/api/insert", { target: loc(PAGE, "<Card>"), where: "around", component: BUTTON })).status).toBe(400);
    expect((await post("/api/insert", { target: loc(PAGE, "<Card>"), where: "inside" })).status).toBe(400);
    expect((await post("/api/insert", { target: loc(PAGE, "<Card>"), where: "inside", component: BUTTON, props: { a: [1] } })).status).toBe(400);
    expect(git("status", "--porcelain")).toBe("");
    expect(agentRuns).toBe(0);
  });
});
