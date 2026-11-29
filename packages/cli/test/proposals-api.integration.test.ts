/**
 * Integration tests for component proposals: `/api/proposals*` on the real Inspa server with a
 * design session, on a temp git copy of examples/ledgerly. Make component writes a proposal in
 * `inspa/drafts/<kebab>/` (#28; src never changes), an agent edit iterates it (fake agent), Promote writes
 * the component and swaps the markup as one step, Discard removes it.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, type AgentAdapter, type EditTask } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const TABLE = "src/billing/InvoiceTable.tsx";
const PROPOSAL = "inspa/drafts/status-cell/StatusCell.tsx";
const NEW = "src/components/StatusCell.tsx";

let dir: string;
let server: InspaServer | undefined;
let tasks: EditTask[] = [];

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");
function loc(file: string, needle: string): string {
  const lines = read(file).split(/\r?\n/);
  const i = lines.findIndex((l) => l.includes(needle));
  return `${file}:${i + 1}:${lines[i]!.indexOf(needle) + 1}`;
}

const invoicesRepo = useLedgerlyRepo("inspa-proposals-api-");

beforeEach(async () => {
  dir = invoicesRepo();
  execFileSync("sh", ["-c", "mkdir -p .inspa && printf '*\\n' > .inspa/.gitignore"], { cwd: dir });
  tasks = [];
  const fake = new FakeAgent();
  const agent: AgentAdapter = {
    name: "fake",
    run: (task, o) => {
      tasks.push(task);
      return fake.run(task, o);
    },
  };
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
/** The status cell: the <td> on the line above <StatusPill>. */
const cell = () => {
  const pill = loc(TABLE, "<StatusPill").split(":");
  return `${TABLE}:${Number(pill[1]) - 1}:13`;
};

describe("component proposals API", () => {
  it("create → list → agent edit → promote: src changes only at Promote, as one step with diffs", async () => {
    const original = read(TABLE);
    const res = await post("/api/proposals", { src: cell(), name: "StatusCell", route: "/" });
    const body = (await res.json()) as { ok: boolean; proposal: Record<string, unknown>; files: string[]; step?: number };
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ ok: true, files: [PROPOSAL], step: 1 });
    expect(body.proposal).toMatchObject({
      name: "StatusCell",
      from: cell(),
      target: NEW,
      route: "/__inspa/proposal/StatusCell",
      props: ["inv"],
      variants: ["Default"],
    });
    // Nothing in the app changed: the proposal is a draft, the only new files (#28).
    expect(read(TABLE)).toBe(original);
    expect(existsSync(join(dir, NEW))).toBe(false);
    expect(git("status", "--porcelain")).toBe("?? inspa/\n");
    const list = (await (await get("/api/proposals")).json()) as { proposals: Array<{ name: string; rootSrc: string }> };
    expect(list.proposals.map((p) => p.name)).toEqual(["StatusCell"]);

    // Add variant: an ordinary agent edit on the proposal's file.
    const edit = await post("/api/edit", { selection: { src: list.proposals[0]!.rootSrc }, prompt: "add a Paid variant" });
    const edited = (await edit.json()) as { ok: boolean; files: string[] };
    expect(edited.ok).toBe(true);
    expect(edited.files).toEqual([PROPOSAL]);
    expect(tasks).toHaveLength(1);
    expect(read(PROPOSAL)).toContain('data-inspa-edit="a"');
    expect(read(TABLE)).toBe(original);

    expect(await (await get("/api/proposals/matches?name=StatusCell")).json()).toEqual({ matches: [] });
    const pr = await post("/api/proposals/promote", { name: "StatusCell", route: "/" });
    const promoted = (await pr.json()) as Record<string, unknown> & { files: string[]; diffs: Array<{ file: string }> };
    expect(pr.status, JSON.stringify(promoted)).toBe(200);
    expect(promoted).toMatchObject({ ok: true, componentFile: NEW, file: TABLE, spots: 1, files: [TABLE, NEW], step: 3 });
    expect(promoted.diffs.map((d) => d.file)).toEqual([TABLE, NEW]);
    expect(read(TABLE)).toContain("<StatusCell inv={inv} />");
    expect(read(NEW)).toContain('data-inspa-edit="a"'); // the iterated proposal is what lands
    expect(read(NEW)).not.toContain("proposalVariants");
    expect(existsSync(join(dir, PROPOSAL))).toBe(false);
    // Its draft folder keeps only the intent record, marked as promoted (#564: marked, not deleted).
    expect(readdirSync(join(dir, "inspa/drafts/status-cell"))).toEqual(["intent.md"]);
    expect(read("inspa/drafts/status-cell/intent.md")).toMatch(/^status: proposal$/m);
    expect(tasks).toHaveLength(1); // Promote itself runs no agent
    // The promote step lists the app files only.
    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; files?: string[]; prompt?: string }> } };
    expect(s.session.steps[3]).toMatchObject({ kind: "component", prompt: "Promoted <StatusCell> to a component" });
    expect(s.session.steps[3]!.files).toEqual(expect.arrayContaining([TABLE, NEW]));
  });

  it("discard removes the proposal and undo brings it back; the app never changes", async () => {
    const original = read(TABLE);
    await post("/api/proposals", { src: cell(), name: "StatusCell" });
    const created = read(PROPOSAL);
    const res = await post("/api/proposals/discard", { name: "StatusCell" });
    expect(res.status).toBe(200);
    expect(existsSync(join(dir, PROPOSAL))).toBe(false);
    expect(await (await get("/api/proposals")).json()).toEqual({ proposals: [] });
    expect((await post("/api/undo")).status).toBe(200);
    // (git may write it back with CRLF line ends on Windows)
    expect(read(PROPOSAL).replace(/\r\n/g, "\n")).toBe(created);
    expect(read(TABLE)).toBe(original);
    expect(git("status", "--porcelain")).toBe("?? inspa/\n");
  });

  it("undo of Make component takes its intent record too, so the same name can be proposed again (#564)", async () => {
    expect((await post("/api/proposals", { src: cell(), name: "StatusCell" })).status).toBe(200);
    expect(existsSync(join(dir, "inspa/drafts/status-cell/intent.md"))).toBe(true);
    expect((await post("/api/undo")).status).toBe(200);
    expect(existsSync(join(dir, "inspa/drafts/status-cell"))).toBe(false);
    expect((await post("/api/proposals", { src: cell(), name: "StatusCell" })).status).toBe(200);
  });

  it("rename, refusals and bad requests", async () => {
    await post("/api/proposals", { src: cell(), name: "StatusCell" });
    const r = await post("/api/proposals/rename", { name: "StatusCell", to: "PillCell" });
    expect(((await r.json()) as { proposal: { name: string; target: string } }).proposal).toMatchObject({
      name: "PillCell",
      target: "src/components/PillCell.tsx",
      proposalFile: "inspa/drafts/pill-cell/PillCell.tsx",
    });
    expect(existsSync(join(dir, "inspa/drafts/status-cell"))).toBe(false);
    expect(await (await post("/api/proposals", { src: cell(), name: "StatusPill" })).json()).toMatchObject({ ok: false, reason: "exists" });
    expect(await (await post("/api/proposals", { src: cell(), name: "cell" })).json()).toMatchObject({ ok: false, reason: "invalid-name" });
    expect((await post("/api/proposals", { name: "X" })).status).toBe(400);
    expect(await (await post("/api/proposals/promote", { name: "Nope" })).json()).toMatchObject({ ok: false, reason: "not-found" });
    expect((await post("/api/proposals/promote", { name: "PillCell", also: "x" })).status).toBe(400);
    // A one-letter name is a take's file name (A.tsx), never a proposal (#28).
    expect(await (await post("/api/proposals", { src: cell(), name: "A" })).json()).toMatchObject({ ok: false, reason: "invalid-name" });
    expect(git("status", "--porcelain")).toBe("?? inspa/\n");
  });
});
