/**
 * Integration tests for Create component (#408): `POST /api/create-component` on the real Inspa
 * server with a design session, on a temp git copy of examples/invoices. No agent runs.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useInvoicesRepo } from "./fixtures/invoices-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const TABLE = "src/billing/InvoiceTable.tsx";
const NEW = "src/components/StatusCell.tsx";

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run for create component");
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
const invoicesRepo = useInvoicesRepo("inspa-create-component-api-");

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

describe("create component API (#408)", () => {
  it("extracts the status cell into src/components as one `component` step that undo reverts", async () => {
    const original = read(TABLE);
    // The status cell: the <td> on the line above <StatusPill>.
    const pill = loc(TABLE, "<StatusPill").split(":");
    const cell = `${TABLE}:${Number(pill[1]) - 1}:13`;
    const res = await post("/api/create-component", { src: cell, name: "StatusCell", route: "/" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, file: TABLE, componentFile: NEW, files: [TABLE, NEW], props: ["inv"], step: 1 });
    expect(read(TABLE)).toContain("<StatusCell inv={inv} />");
    expect(read(TABLE)).toContain('import { StatusCell } from "../components/StatusCell.js";');
    expect(read(NEW)).toContain("export function StatusCell({ inv }: StatusCellProps)");
    expect(body.src).toBe(loc(TABLE, "<StatusCell"));
    expect(agentRuns).toBe(0);

    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; files?: string[] }> } };
    expect(s.session.steps[1]).toMatchObject({ kind: "component", files: [TABLE, NEW] });

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(TABLE)).toBe(original);
    expect(existsSync(join(dir, NEW))).toBe(false);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("refuses a taken name and bad requests, changing nothing", async () => {
    const row = loc(TABLE, "<tr key");
    const taken = await post("/api/create-component", { src: row, name: "StatusPill" });
    expect(taken.status).toBe(422);
    expect(await taken.json()).toMatchObject({ ok: false, reason: "exists" });
    expect(await (await post("/api/create-component", { src: row, name: "row" })).json()).toMatchObject({ reason: "invalid-name" });
    expect((await post("/api/create-component", { src: row })).status).toBe(400);
    expect(git("status", "--porcelain")).toBe("");
    expect(agentRuns).toBe(0);
  });
});
