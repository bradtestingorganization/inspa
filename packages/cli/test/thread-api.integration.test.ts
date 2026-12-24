/**
 * Integration tests for the prompt thread (#256): `GET /api/session/thread` on the real
 * server, with real runEdit jobs, core sessions and the FakeAgent, on a temp git copy of
 * examples/ledgerly.
 */
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory, FakeAgent, firstJsxLine, isEditRunning } from "@inspa/core";
import { createSessionState, NDJSON, startInspaServer, type InspaServer, type SessionState } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const FILE = "src/billing/InvoiceTable.tsx";

let dir: string;
let server: InspaServer | undefined;
let line: number;

// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-thread-api-");

beforeEach(() => {
  dir = invoicesRepo();
  line = firstJsxLine(readFileSync(join(dir, FILE), "utf8"));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function serve(session: SessionState, agent = new FakeAgent()) {
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent, session },
    api: async (req, res) => session.handle(req, res),
  });
  return server;
}

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });
const post = (path: string, body: unknown = {}, accept?: string) =>
  fetch(new URL(path, server!.url), {
    method: "POST",
    headers: { ...headers(), ...(accept ? { accept } : {}) },
    body: JSON.stringify(body),
  });
const sel = () => ({ src: `${FILE}:${line}:5`, component: "InvoiceTable" });

interface Entry {
  id: string;
  prompt: string;
  status: string;
  progress: string[];
  files: string[];
  step?: number;
  undone?: boolean;
  replaces?: string;
  replacedBy?: string;
  selection: { src: string; component?: string };
  error?: string;
}
async function thread(): Promise<{ session: string | null; entries: Entry[] }> {
  const res = await fetch(new URL("/api/session/thread", server!.url), { headers: headers() });
  expect(res.status).toBe(200);
  return (await res.json()) as { session: string | null; entries: Entry[] };
}

describe("prompt thread API (#256)", () => {
  it("lists each edit with progress, result and its step; steps follow undo and drop; replaces links entries", async () => {
    await serve(createSessionState(dir, { history: new EditHistory() }));
    expect(await thread()).toEqual({ session: null, entries: [] });

    const r1 = await post("/api/edit", { selection: sel(), prompt: "- padding: 1px" });
    const b1 = (await r1.json()) as { thread: string; chat: string };
    expect(b1.thread).toBe("t1");
    // Streamed: the first line names the entry.
    const r2 = await post("/api/edit", { selection: sel(), prompt: "- padding: 2px" }, NDJSON);
    const lines = (await r2.text())
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { type: string; id?: string });
    expect(lines[0]).toEqual({ type: "thread", id: "t2", chat: b1.chat });

    let t = await thread();
    expect(t.session).toEqual(expect.any(String));
    expect(t.entries.map((e) => [e.id, e.prompt, e.status, e.step])).toEqual([
      ["t1", "- padding: 1px", "done", 1],
      ["t2", "- padding: 2px", "done", 2],
    ]);
    expect(t.entries[0]!.files).toEqual([FILE]);
    expect(t.entries[0]!.selection).toEqual(sel());
    expect(t.entries[0]!.progress).toContain("Starting your agent…");
    expect(t.entries[0]!.progress.some((p) => p.startsWith("FakeAgent"))).toBe(true);

    // Undo: the step still exists, but is undone.
    expect((await post("/api/session/undo")).status).toBe(200);
    t = await thread();
    expect(t.entries[1]).toMatchObject({ step: 2, undone: true });

    // Edit and rerun of t2 (undo then run, as the UI does): t3 replaces t2, whose undone step stays (3 is the way back to 1).
    const r3 = await post("/api/edit", { selection: sel(), prompt: "- padding: 3px", replaces: "t2" });
    expect(r3.status).toBe(200);
    t = await thread();
    expect(t.entries.map((e) => [e.id, e.step ?? null, e.replaces ?? null, e.replacedBy ?? null])).toEqual([
      ["t1", 1, null, null],
      ["t2", 2, null, "t3"],
      ["t3", 4, "t2", null],
    ]);
    expect(t.entries.map((e) => !!e.undone)).toEqual([false, true, false]);

    // (Renumbering after a drop is covered in src/thread.test.ts; here step 2 builds on step 1's line.)
    expect((await post("/api/session/drop", { n: 1 })).status).toBe(409);
    // A failed edit is an `error` entry.
    const r4 = await post("/api/edit", { selection: { src: "src/App.tsx:1:1" }, prompt: "not jsx" });
    expect(r4.status).toBeGreaterThanOrEqual(400);
    t = await thread();
    expect(t.entries[3]).toMatchObject({ id: "t4", status: "error", error: expect.any(String) });
  });

  it("a running entry lists the progress streamed so far (#266: what a reloaded UI reads)", async () => {
    await serve(createSessionState(dir, { history: new EditHistory() }), new FakeAgent({ delayMs: 30_000 }));
    const res = await post("/api/edit", { selection: sel(), prompt: "slow" }, NDJSON);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    while (!text.includes("FakeAgent: editing")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
    }
    const e = (await thread()).entries[0]!;
    expect(e).toMatchObject({ id: "t1", status: "running" });
    expect(e.progress).toContain("Starting your agent…");
    expect(e.progress.some((p) => p.startsWith("FakeAgent: editing"))).toBe(true);
    // The UI reloads: its stream closes, the edit keeps running and keeps its progress.
    await reader.cancel().catch(() => undefined);
    await new Promise((ok) => setTimeout(ok, 300));
    const after = (await thread()).entries[0]!;
    expect(after.status).toBe("running");
    expect(after.progress).toEqual(e.progress);
    expect((await post("/api/edit/cancel")).status).toBe(200);
    for (let i = 0; i < 200 && isEditRunning(dir); i++) await new Promise((ok) => setTimeout(ok, 20));
    expect((await thread()).entries[0]).toMatchObject({ status: "stopped" });
  });

  it("an edit whose UI went away still finishes and records its step (#266)", async () => {
    await serve(createSessionState(dir, { history: new EditHistory() }), new FakeAgent({ delayMs: 500 }));
    const ac = new AbortController();
    const res = await fetch(new URL("/api/edit", server!.url), {
      method: "POST",
      headers: { ...headers(), accept: NDJSON },
      body: JSON.stringify({ selection: sel(), prompt: "- padding: 4px" }),
      signal: ac.signal,
    });
    await res.body!.getReader().read();
    ac.abort();
    // (The step is recorded just after `done`.)
    for (let i = 0; i < 200 && (await thread()).entries[0]?.step === undefined; i++) await new Promise((ok) => setTimeout(ok, 20));
    expect((await thread()).entries[0]).toMatchObject({ id: "t1", status: "done", step: 1, files: [FILE] });
  });

  it("a stopped edit is `stopped`; a new session starts an empty thread", async () => {
    const state = createSessionState(dir, { history: new EditHistory() });
    await serve(state, new FakeAgent({ delayMs: 30_000 }));
    const ac = new AbortController();
    const res = fetch(new URL("/api/edit", server!.url), {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ selection: sel(), prompt: "slow" }),
      signal: ac.signal,
    }).catch(() => undefined);
    for (let i = 0; i < 200 && !isEditRunning(dir); i++) await new Promise((ok) => setTimeout(ok, 20));
    expect((await thread()).entries[0]).toMatchObject({ id: "t1", status: "running" });
    expect((await post("/api/edit/cancel")).status).toBe(200);
    await res;
    for (let i = 0; i < 200 && isEditRunning(dir); i++) await new Promise((ok) => setTimeout(ok, 20));
    expect((await thread()).entries[0]).toMatchObject({ id: "t1", status: "stopped" });

    expect((await post("/api/session/new", { name: "Second" })).status).toBe(200);
    expect((await thread()).entries).toEqual([]);
  });
});
