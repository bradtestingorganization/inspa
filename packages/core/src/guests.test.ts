/**
 * Guest runs on host files (#198, part 1): the host's guest settings and the admission decision.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import { CONTROLS_FILE, DEFAULT_CONTROLS, DEFAULT_GUEST_SETTINGS, readAgentControls, writeAgentControls, type AgentControls } from "./controls.js";
import { runEdit } from "./edit/run.js";
import { admitGuestCommand, cleanGuestPerson, guestAuthor, guestCommandTargets, MAX_GUEST_PERSON, type GuestCommandEnvelope } from "./guests.js";
import { checkpoint, createSession, loadSession } from "./session/session.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));

let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-guests-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const controls = (patch: Partial<AgentControls> = {}): AgentControls => ({ ...DEFAULT_CONTROLS, guests: { ...DEFAULT_GUEST_SETTINGS }, ...patch });
const enqueue = (role: "editor" | "reviewer", src = "src/App.tsx:7:7", agent = "fake"): GuestCommandEnvelope => ({
  from: { person: "Maya Guest", role },
  command: { name: "runs.enqueue", agent, input: { prompt: "make it pop", selection: { src, component: "App" } } },
});

describe("guest settings in the controls (#198)", () => {
  it("default to runs allowed, each run approved by the host (Decisions › Guest agents)", () => {
    expect(DEFAULT_GUEST_SETTINGS).toEqual({ allowRuns: true, approveEachRun: true });
    expect(readAgentControls(root).guests).toEqual({ allowRuns: true, approveEachRun: true });
  });

  it("merge one setting at a time and refuse a bad one", () => {
    expect(writeAgentControls(root, { guests: { approveEachRun: false } }).guests).toEqual({ allowRuns: true, approveEachRun: false });
    expect(writeAgentControls(root, { guests: { allowRuns: false } }).guests).toEqual({ allowRuns: false, approveEachRun: false });
    expect(readAgentControls(root).guests).toEqual({ allowRuns: false, approveEachRun: false });
    expect(() => writeAgentControls(root, { guests: { allowRuns: "no" } })).toThrow(/guests.allowRuns/);
    expect(() => writeAgentControls(root, { guests: true })).toThrow(/guests must be an object/);
    expect(readAgentControls(root).guests).toEqual({ allowRuns: false, approveEachRun: false });
    // a write never changes the defaults it started from
    expect(DEFAULT_CONTROLS.guests).toEqual({ allowRuns: true, approveEachRun: true });
  });

  it("read a broken or missing field as its default", () => {
    mkdirSync(join(root, ".inspa"));
    writeFileSync(join(root, CONTROLS_FILE), JSON.stringify({ guests: { allowRuns: false, approveEachRun: "x" } }));
    expect(readAgentControls(root).guests).toEqual({ allowRuns: false, approveEachRun: true });
    writeFileSync(join(root, CONTROLS_FILE), JSON.stringify({ scope: "screen", guests: [] }));
    expect(readAgentControls(root).guests).toEqual(DEFAULT_GUEST_SETTINGS);
  });
});

describe("admitGuestCommand (#198)", () => {
  it("admits an editor's run on an unlocked element, waiting for the host by default, credited to the guest", () => {
    expect(admitGuestCommand(controls(), enqueue("editor"))).toEqual({ ok: true, author: { person: "Maya Guest", agent: "fake" }, sandbox: "guest", needsApproval: "host" });
  });

  it("lets the run start at once when the host turned approval per run off", () => {
    expect(admitGuestCommand(controls({ guests: { allowRuns: true, approveEachRun: false } }), enqueue("editor"))).toEqual({ ok: true, author: { person: "Maya Guest", agent: "fake" }, sandbox: "guest" });
  });

  it("refuses a run on a locked element and names the lock", () => {
    const got = admitGuestCommand(controls({ locks: ["src/App.tsx:7"] }), enqueue("editor"));
    expect(got).toMatchObject({ ok: false, code: "locked", lock: "src/App.tsx:7" });
    if (got.ok) return;
    expect(got.reason).toContain("src/App.tsx:7");
    // a lock on one of several selected elements counts too
    const also: GuestCommandEnvelope = { ...enqueue("editor", "src/App.tsx:3:1"), command: { name: "runs.enqueue", input: { selection: { src: "src/App.tsx:3:1", also: [{ src: "src/App.tsx:7:7" }] } } } };
    expect(admitGuestCommand(controls({ locks: ["src/App.tsx:7"] }), also)).toMatchObject({ ok: false, code: "locked", lock: "src/App.tsx:7" });
  });

  it("refuses a reviewer's run, and every guest run when the host turned guest runs off", () => {
    expect(admitGuestCommand(controls(), enqueue("reviewer"))).toMatchObject({ ok: false, code: "reviewer" });
    expect(admitGuestCommand(controls({ guests: { allowRuns: false, approveEachRun: true } }), enqueue("editor"))).toMatchObject({ ok: false, code: "runs-off" });
  });

  it("refuses runs.approve and runs.reject from any guest: approving is the host's", () => {
    for (const name of ["runs.approve", "runs.reject"]) {
      for (const role of ["editor", "reviewer"] as const) {
        expect(admitGuestCommand(controls(), { from: { person: "Maya Guest", role }, command: { name, input: { id: "run-1" } } })).toMatchObject({ ok: false, code: "host-only" });
      }
    }
  });

  it("admits an editor's direct edit at once, inside the locks; a reviewer's is refused", () => {
    const edit = (role: "editor" | "reviewer"): GuestCommandEnvelope => ({ from: { person: "Maya Guest", role }, command: { name: "edit.text", input: { src: "src/App.tsx:7:7", text: "Hi" } } });
    expect(admitGuestCommand(controls(), edit("editor"))).toEqual({ ok: true, author: { person: "Maya Guest" } });
    expect(admitGuestCommand(controls({ locks: ["src/App.tsx:7"] }), edit("editor"))).toMatchObject({ ok: false, code: "locked" });
    expect(admitGuestCommand(controls(), edit("reviewer"))).toMatchObject({ ok: false, code: "reviewer" });
  });

  it("finds a locked location in any field: a move's from, srcs[], items[].src, a run's marks", () => {
    const locked = controls({ locks: ["src/App.tsx:7"] });
    const env = (name: string, input: Record<string, unknown>): GuestCommandEnvelope => ({ from: { person: "Maya Guest", role: "editor" }, command: { name, input } });
    expect(admitGuestCommand(locked, env("edit.move", { from: "src/App.tsx:7:3", to: "src/App.tsx:3:1" }))).toMatchObject({ ok: false, code: "locked", lock: "src/App.tsx:7" });
    expect(admitGuestCommand(locked, env("edit.wrap", { srcs: ["src/App.tsx:3:1", "src/App.tsx:7:7"] }))).toMatchObject({ ok: false, code: "locked" });
    expect(admitGuestCommand(locked, env("edit.structure", { items: [{ src: "src/App.tsx:7" }] }))).toMatchObject({ ok: false, code: "locked" });
    expect(admitGuestCommand(locked, env("runs.enqueue", { prompt: "x", targets: [{ marks: [{ src: "src/App.tsx:7:1" }] }] }))).toMatchObject({ ok: false, code: "locked" });
    expect(admitGuestCommand(locked, env("edit.move", { from: "src/App.tsx:3:1", to: "src/App.tsx:4:1" }))).toMatchObject({ ok: true });
  });

  it("refuses a guest's undo: it would take back the host's step", () => {
    expect(admitGuestCommand(controls(), { from: { person: "Maya Guest", role: "editor" }, command: { name: "edit.undo", input: {} } })).toMatchObject({ ok: false, code: "host-only" });
  });

  it("reads targets and keeps a guest's name to one bounded line", () => {
    expect(guestCommandTargets({ input: { selection: { src: "a.tsx:1:4", also: [{ src: "b.tsx:2" }, {}, null] }, prompt: "make it pop" } })).toEqual(["a.tsx:1", "b.tsx:2"]);
    expect(guestCommandTargets({ input: {} })).toEqual([]);
    let deep: Record<string, unknown> = { src: "a.tsx:1" };
    for (let i = 0; i < 20; i++) deep = { x: deep };
    expect(() => guestCommandTargets({ input: deep })).toThrow(/too large/);
    expect(cleanGuestPerson("  Maya\nGuest\u0007 ")).toBe("Maya Guest");
    expect(cleanGuestPerson("x".repeat(500))).toHaveLength(MAX_GUEST_PERSON);
    expect(cleanGuestPerson("   ")).toBeNull();
    expect(() => guestAuthor({ person: "\n" })).toThrow(/name the person/);
  });
});

describe("a guest's step is credited to the guest, not the host (#198)", () => {
  beforeEach(() => {
    cpSync(FIXTURE, root, { recursive: true });
    writeFileSync(join(root, ".gitignore"), ".inspa/\n");
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Bea Host");
    git("config", "user.email", "bea@example.com");
    git("config", "commit.gpgsign", "false");
    git("add", ".");
    git("commit", "-q", "-m", "init");
  });

  it("an admitted fake-agent run lands a step whose person is the guest and agent the guest's", async () => {
    const admitted = admitGuestCommand(readAgentControls(root), enqueue("editor"));
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;
    const s = await createSession(root, { name: "Shared" });
    const job = runEdit({ root, selection: { src: "src/App.tsx:7:7", component: "App" }, prompt: "make it pop", agent: new FakeAgent() });
    for await (const _ of job) void _;
    const done = await job.result;
    expect(done.type).toBe("done");
    if (done.type !== "done") return;
    const cp = await checkpoint(s, { kind: "prompt", prompt: "make it pop", author: { ...done.author, ...admitted.author } });
    expect(cp.author).toMatchObject({ person: "Maya Guest", agent: "fake" });
    const again = await loadSession(root, s.id);
    expect(again?.checkpoints.at(-1)?.author?.person).toBe("Maya Guest");
    expect(JSON.stringify(again?.checkpoints.at(-1))).not.toContain("Bea Host");
  });
});
