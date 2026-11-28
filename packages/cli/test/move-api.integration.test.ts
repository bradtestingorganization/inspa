/**
 * Integration tests for drag to reorder (#340): `POST /api/move` on the real Inspa server with a
 * design session, on a temp git copy of examples/invoices. No agent runs.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useInvoicesRepo } from "./fixtures/invoices-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const PAGE = "src/billing/InvoicesPage.tsx";

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run for a move");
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

// examples/invoices committed once per file, copied per test (#432).
const invoicesRepo = useInvoicesRepo("inspa-move-api-");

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
const post = (path: string, body: unknown = {}) =>
  fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
const get = (path: string) => fetch(new URL(path, server!.url), { headers: headers() });

describe("move API (#340)", () => {
  it("swaps the two toolbar buttons as one `move` session step that undo reverts", async () => {
    const original = read(PAGE);
    const exportSite = loc(PAGE, '<Button variant="secondary">Export</Button>');
    const newSite = loc(PAGE, "<Button>New invoice</Button>");
    const res = await post("/api/move", { src: exportSite, target: newSite, where: "after", route: "/" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { src: string; message: string; step: number; files: string[] };
    expect(body).toMatchObject({ ok: true, file: PAGE, files: [PAGE], from: exportSite, message: "Move <Button> after <Button>", step: 1 });
    const now = read(PAGE);
    expect(now.indexOf(">New invoice</Button>")).toBeLessThan(now.indexOf(">Export</Button>"));
    // The answer says where the moved element starts now.
    expect(body.src).toBe(loc(PAGE, '<Button variant="secondary">Export</Button>'));
    // Only those two lines changed places.
    expect(now.split("\n").sort()).toEqual(original.split("\n").sort());
    expect(agentRuns).toBe(0);

    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; prompt?: string; files?: string[] }> } };
    expect(s.session.steps[1]).toMatchObject({ kind: "move", prompt: "Move <Button> after <Button>", files: [PAGE] });

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(PAGE)).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("refuses list items, cross-file moves, no-ops and bad requests, changing nothing", async () => {
    const TABLE = "src/billing/InvoiceTable.tsx";
    const row = loc(TABLE, "<tr key");
    const head = loc(TABLE, "<thead");
    const list = await post("/api/move", { src: row, target: head, where: "before" });
    expect(list.status).toBe(422);
    expect(await list.json()).toMatchObject({ ok: false, reason: "list" });

    const exportSite = loc(PAGE, '<Button variant="secondary">Export</Button>');
    const cross = await post("/api/move", { src: exportSite, target: head, where: "before" });
    expect(await cross.json()).toMatchObject({ reason: "cross-file" });
    const same = await post("/api/move", { src: exportSite, target: loc(PAGE, "<Button>New invoice</Button>"), where: "before" });
    expect(await same.json()).toMatchObject({ reason: "unchanged" });

    expect((await post("/api/move", { src: exportSite, target: head })).status).toBe(400);
    expect((await post("/api/move", { target: head, where: "after" })).status).toBe(400);
    expect(git("status", "--porcelain")).toBe("");
    expect(agentRuns).toBe(0);
  });
});
