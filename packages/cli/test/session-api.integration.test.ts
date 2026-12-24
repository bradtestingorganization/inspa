/**
 * Integration tests for the session history API (#205): the real Inspa server, the real
 * runEdit job, core sessions and the FakeAgent, on a temp git copy of examples/ledgerly.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory, FakeAgent, firstJsxLine } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer, type SessionState } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const FILE = "src/billing/InvoiceTable.tsx";

let dir: string;
let server: InspaServer | undefined;
let line: number;

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = () => readFileSync(join(dir, FILE), "utf8");
const lf = (s: string) => s.replace(/\r\n/g, "\n");

// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-session-api-");

beforeEach(() => {
  dir = invoicesRepo();
  line = firstJsxLine(read());
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function serve(session: SessionState) {
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent: new FakeAgent(), session },
    api: async (req, res) => session.handle(req, res),
  });
  return server;
}

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });

function post(path: string, body: unknown = {}) {
  return fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
}

async function edit(pad: number) {
  const res = await post("/api/edit", {
    selection: { src: `${FILE}:${line}:5`, component: "InvoiceTable" },
    prompt: `- padding: ${pad}px`,
  });
  expect(res.status).toBe(200);
  return read();
}

interface PublicStep {
  n: number;
  kind: string;
  prompt?: string;
  src?: string;
  component?: string;
  also?: Array<{ src: string; component?: string }>;
  files?: string[];
}
interface PublicSession {
  id: string;
  name: string;
  cur: number;
  steps: PublicStep[];
}

async function getSession(): Promise<PublicSession | null> {
  const res = await fetch(new URL("/api/session", server!.url), { headers: headers() });
  expect(res.status).toBe(200);
  return ((await res.json()) as { session: PublicSession | null }).session;
}

describe("session history API (#205)", () => {
  it("three edits are three steps; undo twice puts the files back on disk, redo and goto work", async () => {
    const history = new EditHistory();
    await serve(createSessionState(dir, { history }));
    expect(await getSession()).toBeNull();
    const original = read();
    const after1 = await edit(1);
    const after2 = await edit(2);
    const after3 = await edit(3);
    expect(new Set([original, after1, after2, after3]).size).toBe(4);

    const s = (await getSession())!;
    expect(s.cur).toBe(3);
    expect(s.steps.map((x) => x.kind)).toEqual(["manual", "prompt", "prompt", "prompt"]);
    expect(s.steps[3]).toMatchObject({ n: 3, prompt: "- padding: 3px", component: "InvoiceTable", src: `${FILE}:${line}:5`, files: [FILE] });

    const u1 = await post("/api/session/undo");
    expect(await u1.json()).toMatchObject({ ok: true, files: [FILE], session: { cur: 2 } });
    expect(read()).toBe(after2);
    // /api/undo is an alias of session undo.
    expect((await post("/api/undo")).status).toBe(200);
    expect(read()).toBe(after1);
    expect(history.size).toBe(1); // chain editing follows the session position

    expect(await (await post("/api/session/redo")).json()).toMatchObject({ ok: true, session: { cur: 2 } });
    expect(read()).toBe(after2);
    expect(history.size).toBe(2);

    expect((await post("/api/session/goto", { n: 0 })).status).toBe(200);
    expect(read()).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
    const nothing = await post("/api/session/undo");
    expect(nothing.status).toBe(409);
    expect(await nothing.json()).toMatchObject({ reason: "nothing-to-undo" });

    expect((await post("/api/session/goto", { n: 3 })).status).toBe(200);
    expect(read()).toBe(after3);
    expect(await (await post("/api/session/redo")).json()).toMatchObject({ ok: false, reason: "nothing-to-redo" });
  });

  it("a multi-select step records every call site (#277)", async () => {
    await serve(createSessionState(dir));
    const lines = read().split("\n");
    const second = lines.findIndex((l, i) => i >= line && /^\s*<[A-Za-z]/.test(l)) + 1;
    expect(second).toBeGreaterThan(line);
    const col = lines[second - 1]!.indexOf("<") + 1;
    const res = await post("/api/edit", {
      selection: {
        src: `${FILE}:${line}:5`,
        component: "InvoiceTable",
        also: [{ src: `${FILE}:${second}:${col}`, component: "Row", usage: `${FILE}:${second}:${col}` }],
      },
      prompt: "- padding: 4px",
    });
    expect(res.status).toBe(200);
    const s = (await getSession())!;
    expect(s.steps).toHaveLength(2);
    expect(s.steps[1]).toMatchObject({ src: `${FILE}:${line}:5`, component: "InvoiceTable", also: [{ src: `${FILE}:${second}:${col}`, component: "Row" }] });
  });

  it("a Select matching step records how many elements it covered (#445)", async () => {
    await serve(createSessionState(dir));
    const res = await post("/api/edit", { selection: { src: `${FILE}:${line}:5`, component: "InvoiceTable", count: 7 }, prompt: "- padding: 4px" });
    expect(res.status).toBe(200);
    const s = (await getSession())!;
    expect(s.steps[1]).toMatchObject({ src: `${FILE}:${line}:5`, count: 7 });
  });

  it("a new edit after undo keeps the undone one", async () => {
    await serve(createSessionState(dir));
    await edit(1);
    await edit(2);
    await post("/api/session/undo");
    await edit(5);
    const s = (await getSession())!;
    expect(s.steps.map((x) => x.prompt ?? null)).toEqual([null, "- padding: 1px", "- padding: 2px", null, "- padding: 5px"]);
    expect(s.steps[3]).toMatchObject({ kind: "revert", reverts: [2], back: 1 });
    expect(s.cur).toBe(4);
    const { days } = await (await fetch(new URL("/api/session/history", server!.url), { headers: headers() })).json();
    const entries = (days as Array<{ entries: Array<{ prompt?: string; changes: Array<{ status: string }> }> }>).flatMap((d) => d.entries);
    expect(entries.map((e) => [e.prompt, e.changes[0]!.status])).toEqual([
      ["- padding: 5px", "landed"],
      ["- padding: 2px", "reverted"],
      ["- padding: 1px", "landed"],
    ]);
  });

  it("drops a step, renames and starts a new session", async () => {
    await serve(createSessionState(dir));
    const original = read();
    await edit(1);
    // A second file edited by the next step, so dropping step 1 doesn't clash with it.
    const other = await post("/api/edit", {
      selection: { src: `src/App.tsx:${firstJsxLine(readFileSync(join(dir, "src/App.tsx"), "utf8"))}:5` },
      prompt: "- padding: 9px",
    });
    expect(other.status).toBe(200);
    const res = await post("/api/session/drop", { n: 1 });
    expect(await res.json()).toMatchObject({ ok: true, files: [FILE], session: { cur: 1 } });
    expect(read()).toBe(original);
    expect((await getSession())!.steps.map((x) => x.prompt ?? null)).toEqual([null, "- padding: 9px"]);

    expect((await post("/api/session/drop", { n: 0 })).status).toBe(400);
    expect((await post("/api/session/goto", { n: 7 })).status).toBe(400);
    expect((await post("/api/session/goto", { n: "1" })).status).toBe(400);

    expect(await (await post("/api/session/rename", { name: "Invoice polish" })).json()).toMatchObject({ ok: true, session: { name: "Invoice polish" } });
    expect((await post("/api/session/rename", { name: " " })).status).toBe(400);

    const before = (await getSession())!.id;
    const fresh = await (await post("/api/session/new", { name: "Round two" })).json();
    expect(fresh).toMatchObject({ ok: true, session: { name: "Round two", cur: 0, steps: [{ n: 0 }] } });
    expect(fresh.session.id).not.toBe(before);
    expect(git("status", "--porcelain")).not.toBe(""); // the files stay as they are
  });

  it("undoes one earlier change as a new step, keeping later ones; refuses a clash (Changes, revert)", async () => {
    await serve(createSessionState(dir));
    const original = read();
    await edit(1);
    const other = await post("/api/edit", {
      selection: { src: `src/App.tsx:${firstJsxLine(readFileSync(join(dir, "src/App.tsx"), "utf8"))}:5` },
      prompt: "- padding: 9px",
    });
    expect(other.status).toBe(200);
    const app = readFileSync(join(dir, "src/App.tsx"), "utf8");
    const res = await post("/api/session/revert", { n: 1 });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, files: [FILE], reverted: [1], step: 3, session: { cur: 3 } });
    expect(json.session.steps[3]).toMatchObject({ kind: "revert", summary: "Undid change 1: - padding: 1px" });
    expect(lf(read())).toBe(lf(original)); // (LF: a Windows checkout may write CRLF)
    expect(readFileSync(join(dir, "src/App.tsx"), "utf8")).toBe(app);
    // Undo of the revert step brings the change back.
    await post("/api/session/undo");
    expect(lf(read())).not.toBe(lf(original));
    await post("/api/session/redo");
    expect(lf(read())).toBe(lf(original)); // (LF: a Windows checkout may write CRLF)
    // Already undone: nothing to undo.
    expect(await (await post("/api/session/revert", { n: 1 })).json()).toMatchObject({ ok: false, reason: "nothing-to-undo" });
    expect((await post("/api/session/revert", { n: 0 })).status).toBe(400);
    expect((await post("/api/session/revert", { steps: [9] })).status).toBe(400);
  });

  it("refuses to undo a change a later one built on, naming the file, and changes nothing", async () => {
    await serve(createSessionState(dir));
    await edit(1);
    await edit(2);
    const now = read();
    const res = await post("/api/session/revert", { n: 1 });
    expect(res.status).toBe(409);
    const json = (await res.json()) as { reason: string; files: string[]; error: string; ok: boolean };
    expect(json).toMatchObject({ ok: false, reason: "conflict", files: [FILE] });
    expect(json.error).toMatch(/Can't undo change 1/);
    expect(read()).toBe(now);
    expect((await getSession())!.cur).toBe(2);
  });

  it("undo and a jump back go ahead over a file saved by hand, and keep what was saved", async () => {
    await serve(createSessionState(dir));
    const original = read();
    await edit(1);
    appendFileSync(join(dir, FILE), "\n// typed by hand\n");
    const typed = read();
    expect((await post("/api/session/undo")).status).toBe(200);
    expect(lf(read())).toBe(lf(original) + "\n// typed by hand\n");
    expect((await post("/api/session/redo")).status).toBe(200);
    expect(read()).toBe(typed);

    appendFileSync(join(dir, FILE), "// and more\n");
    const more = read();
    const back = (await (await post("/api/session/goto", { n: 0 })).json()) as { ok: boolean; from: number };
    expect(back.ok).toBe(true);
    expect(read()).toBe(original);
    expect((await post("/api/session/goto", { n: back.from })).status).toBe(200);
    expect(read()).toBe(more);
  });

  it("survives a restart: the session, its position and undo come back", async () => {
    await serve(createSessionState(dir));
    const original = read();
    const after1 = await edit(1);
    await edit(2);
    await post("/api/session/undo");
    const before = (await getSession())!;
    await server!.close();

    const history = new EditHistory();
    await serve(createSessionState(dir, { history }));
    const after = (await getSession())!;
    expect(after).toEqual(before);
    expect(after.cur).toBe(1);
    expect(history.size).toBe(1);
    expect(read()).toBe(after1);
    expect((await post("/api/undo")).status).toBe(200);
    expect(read()).toBe(original);
    expect((await post("/api/session/redo")).status).toBe(200);
    await edit(4);
    expect((await getSession())!.steps).toHaveLength(5);
  });

  it("doesn't pick up a session once HEAD moved on", async () => {
    await serve(createSessionState(dir));
    await edit(1);
    await server!.close();
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "ship it");
    await serve(createSessionState(dir));
    expect(await getSession()).toBeNull();
  });

  it("answers 405 for GETs on actions, 409 busy while an edit runs", async () => {
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    const slow = new FakeAgent();
    const run = slow.run.bind(slow);
    slow.run = async (task, opts) => {
      await gate;
      return run(task, opts);
    };
    const session = createSessionState(dir);
    server = await startInspaServer({
      uiDir: fakeUi,
      appUrl: "http://localhost:5999/",
      port: 0,
      edit: { root: dir, agent: slow, session },
      api: async (req, res) => session.handle(req, res),
    });
    expect((await fetch(new URL("/api/session/undo", server.url), { headers: headers() })).status).toBe(405);
    const running = post("/api/edit", { selection: { src: `${FILE}:${line}:5` }, prompt: "- padding: 3px" });
    await new Promise((r) => setTimeout(r, 300));
    const busy = await post("/api/session/goto", { n: 0 });
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ reason: "busy" });
    release();
    expect((await running).status).toBe(200);
  });
});
