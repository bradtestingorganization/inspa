/**
 * Integration tests for POST /api/undo (#107): the real Inspa server, the real
 * runEdit job and core's snapshot/restore (#54), the FakeAgent, on a temp git copy
 * of examples/ledgerly.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, firstJsxLine, type AgentAdapter, type RunOptions } from "@inspa/core";
import { NDJSON, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const FILE = "src/billing/InvoiceTable.tsx";
const OTHER = "src/App.tsx";

let dir: string;
let server: InspaServer | undefined;
let line: number;

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();

// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-undo-api-");

beforeEach(() => {
  dir = invoicesRepo();
  line = firstJsxLine(readFileSync(join(dir, FILE), "utf8"));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function serve(agent: AgentAdapter = new FakeAgent()) {
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, edit: { root: dir, agent } });
  return server;
}

function post(path: string, body: unknown = {}, accept?: string) {
  return fetch(new URL(path, server!.url), {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(server!.url).origin, ...(accept ? { accept } : {}) },
    body: JSON.stringify(body),
  });
}

const edit = (accept?: string) => post("/api/edit", { selection: { src: `${FILE}:${line}:5`, component: "InvoiceTable" }, prompt: "make it pop" }, accept);

describe("POST /api/undo", () => {
  it("answers 409 nothing-to-undo before any edit", async () => {
    await serve();
    const res = await post("/api/undo");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, reason: "nothing-to-undo" });
  });

  it("only accepts POST", async () => {
    await serve();
    expect((await fetch(new URL("/api/undo", server!.url))).status).toBe(405);
  });

  it("reverts the last edit and leaves the user's other changes alone", async () => {
    await serve();
    // The designer's own uncommitted work, before and around the edit.
    appendFileSync(join(dir, OTHER), "\n// my own note\n");
    const otherBefore = readFileSync(join(dir, OTHER), "utf8");
    const original = readFileSync(join(dir, FILE), "utf8");

    const res = await edit();
    expect(res.status).toBe(200);
    expect(readFileSync(join(dir, FILE), "utf8")).not.toBe(original);
    writeFileSync(join(dir, "notes.txt"), "made during the edit review\n");

    const undo = await post("/api/undo");
    expect(undo.status).toBe(200);
    expect(await undo.json()).toEqual({ ok: true, files: [FILE], restored: [FILE], removed: [] });
    expect(readFileSync(join(dir, FILE), "utf8")).toBe(original);
    expect(readFileSync(join(dir, OTHER), "utf8")).toBe(otherBefore);
    expect(readFileSync(join(dir, "notes.txt"), "utf8")).toContain("review");
    // git diff shows only the user's own change.
    expect(git("diff", "--name-only").trim()).toBe(OTHER);

    // Undo is one-shot.
    const again = await post("/api/undo");
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ reason: "nothing-to-undo" });
  });

  it("is available as soon as a streamed edit reports done", async () => {
    await serve();
    const original = readFileSync(join(dir, FILE), "utf8");
    const res = await edit(NDJSON);
    const text = await res.text();
    expect(text).toContain('"type":"done"');
    const undo = await post("/api/undo");
    expect(undo.status).toBe(200);
    expect(readFileSync(join(dir, FILE), "utf8")).toBe(original);
    expect(git("status", "--porcelain").trim()).toBe("");
  });

  it("refuses with 409 conflict when the file changed after the edit, and changes nothing", async () => {
    await serve();
    await edit();
    appendFileSync(join(dir, FILE), "\n// tweaked by hand\n");
    const edited = readFileSync(join(dir, FILE), "utf8");
    const undo = await post("/api/undo");
    expect(undo.status).toBe(409);
    expect(await undo.json()).toMatchObject({ ok: false, reason: "conflict", files: [FILE] });
    expect(readFileSync(join(dir, FILE), "utf8")).toBe(edited);
  });

  it("has nothing to undo after an edit that changed no files", async () => {
    await serve({ name: "noop", run: async () => ({ summary: "nothing to do" }) } as AgentAdapter);
    expect((await edit()).status).toBe(200);
    const again = await post("/api/undo");
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ ok: false, reason: "nothing-to-undo" });
  });

  it("answers 409 busy while an edit is running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    const slow: AgentAdapter = {
      name: "slow",
      run: async (_t: unknown, _o: RunOptions) => {
        await gate;
        return { summary: "done" };
      },
    } as AgentAdapter;
    await serve(slow);
    const running = edit();
    let saw = false;
    for (let i = 0; i < 100 && !saw; i++) {
      const r = await post("/api/undo");
      const body = (await r.json()) as { reason?: string };
      if (r.status === 409 && body.reason === "busy") saw = true;
      else await new Promise((ok) => setTimeout(ok, 20));
    }
    expect(saw).toBe(true);
    release();
    expect((await running).status).toBe(200);
  });
});

describe("edits as session steps (#208)", () => {
  it("records each successful edit as a prompt step of the shared session", async () => {
    const { createSessionState } = await import("../src/index.js");
    const session = createSessionState(dir);
    server = await startInspaServer({
      uiDir: fakeUi,
      appUrl: "http://localhost:5999/",
      port: 0,
      edit: { root: dir, agent: new FakeAgent(), session },
    });
    expect((await edit()).status).toBe(200);
    const s = session.current()!;
    expect(s.checkpoints.map((c) => c.kind)).toEqual(["manual", "prompt"]);
    expect(s.checkpoints[1]).toMatchObject({ prompt: "make it pop", src: `${FILE}:${line}:5`, component: "InvoiceTable" });
    // Undo (#107) goes through the session, so its position matches the files.
    const undo = await post("/api/undo");
    // #205: the answer also carries the session, now at step 0.
    expect(await undo.json()).toMatchObject({ ok: true, files: [FILE], restored: [FILE], removed: [], session: { cur: 0 } });
    expect(s.cur).toBe(0);
    expect(git("status", "--porcelain")).toBe("");
    const again = await post("/api/undo");
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ ok: false, reason: "nothing-to-undo" });
  });

  it("records hand edits before an edit as their own step, and an undo keeps new hand edits", async () => {
    const { createSessionState } = await import("../src/index.js");
    const session = createSessionState(dir);
    server = await startInspaServer({
      uiDir: fakeUi,
      appUrl: "http://localhost:5999/",
      port: 0,
      edit: { root: dir, agent: new FakeAgent(), session },
    });
    await session.ensure();
    const before = readFileSync(join(dir, FILE), "utf8");
    appendFileSync(join(dir, OTHER), "\n// my own note\n");
    expect((await edit()).status).toBe(200);
    expect(session.current()!.checkpoints.map((c) => c.kind)).toEqual(["manual", "manual", "prompt"]);
    appendFileSync(join(dir, FILE), "\n// typed by hand\n");
    const undo = await post("/api/undo");
    expect(undo.status).toBe(200);
    expect(readFileSync(join(dir, FILE), "utf8")).toBe(`${before}\n// typed by hand\n`);
    expect(readFileSync(join(dir, OTHER), "utf8")).toContain("my own note");
  });
});
