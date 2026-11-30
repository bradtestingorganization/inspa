/**
 * Guest runs on host files (#198, part 1): the host's guest settings and the admission decision.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import { resolveInsideRoot } from "./context.js";
import { CONTROLS_FILE, DEFAULT_CONTROLS, DEFAULT_GUEST_SETTINGS, readAgentControls, writeAgentControls, type AgentControls } from "./controls.js";
import type { FileDiff } from "./edit/diff.js";
import { editJsxStructure } from "./edit/duplicate.js";
import { moveJsxElement } from "./edit/move.js";
import { runEdit } from "./edit/run.js";
import { touchedLocks } from "./guardrails/ask-first.js";
import {
  admitGuestCommand,
  cleanGuestPerson,
  GUEST_DIRECT_EDITS,
  guestAuthor,
  guestCommandTargets,
  guestEditTouchedLock,
  guestLocationKey,
  MAX_GUEST_PERSON,
  type GuestCommandEnvelope,
} from "./guests.js";
import { checkpoint, createSession, loadSession } from "./session/session.js";
import { parseSourceLocation } from "./source.js";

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
const env = (name: string, input: Record<string, unknown>, role: "editor" | "reviewer" = "editor"): GuestCommandEnvelope => ({
  from: { person: "Maya Guest", role },
  command: { name, input },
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
    expect(admitGuestCommand(root, controls(), enqueue("editor"))).toEqual({
      ok: true,
      author: { person: "Maya Guest", agent: "fake" },
      sandbox: "guest",
      needsApproval: "host",
    });
  });

  it("lets the run start at once when the host turned approval per run off", () => {
    expect(admitGuestCommand(root, controls({ guests: { allowRuns: true, approveEachRun: false } }), enqueue("editor"))).toEqual({
      ok: true,
      author: { person: "Maya Guest", agent: "fake" },
      sandbox: "guest",
    });
  });

  it("refuses a run on a locked element and names the lock", () => {
    const got = admitGuestCommand(root, controls({ locks: ["src/App.tsx:7"] }), enqueue("editor"));
    expect(got).toMatchObject({ ok: false, code: "locked", lock: "src/App.tsx:7" });
    if (got.ok) return;
    expect(got.reason).toContain("src/App.tsx:7");
    // a lock on one of several selected elements counts too
    const also: GuestCommandEnvelope = {
      ...enqueue("editor", "src/App.tsx:3:1"),
      command: { name: "runs.enqueue", input: { selection: { src: "src/App.tsx:3:1", also: [{ src: "src/App.tsx:7:7" }] } } },
    };
    expect(admitGuestCommand(root, controls({ locks: ["src/App.tsx:7"] }), also)).toMatchObject({ ok: false, code: "locked", lock: "src/App.tsx:7" });
  });

  it("refuses a reviewer's run, and every guest run when the host turned guest runs off", () => {
    expect(admitGuestCommand(root, controls(), enqueue("reviewer"))).toMatchObject({ ok: false, code: "reviewer" });
    expect(admitGuestCommand(root, controls({ guests: { allowRuns: false, approveEachRun: true } }), enqueue("editor"))).toMatchObject({
      ok: false,
      code: "runs-off",
    });
  });

  it("refuses runs.approve and runs.reject from any guest: approving is the host's", () => {
    for (const name of ["runs.approve", "runs.reject"]) {
      for (const role of ["editor", "reviewer"] as const) {
        expect(admitGuestCommand(root, controls(), env(name, { id: "run-1" }, role))).toMatchObject({ ok: false, code: "host-only" });
      }
    }
  });

  it("admits an editor's direct edit at once, inside the locks; a reviewer's is refused", () => {
    const edit = (role: "editor" | "reviewer") => env("edit.textEdit", { src: "src/App.tsx:7:7", text: "Hi" }, role);
    expect(admitGuestCommand(root, controls(), edit("editor"))).toEqual({ ok: true, author: { person: "Maya Guest" } });
    expect(admitGuestCommand(root, controls({ locks: ["src/App.tsx:7"] }), edit("editor"))).toMatchObject({ ok: false, code: "locked" });
    expect(admitGuestCommand(root, controls(), edit("reviewer"))).toMatchObject({ ok: false, code: "reviewer" });
  });

  it("admits a contributor's run, always held for the host, credited to them; refuses their direct edits (PP-10)", () => {
    const contributor = (patch: Partial<AgentControls> = {}) =>
      admitGuestCommand(root, controls(patch), { ...enqueue("editor"), from: { person: "Pat PM", role: "contributor" } });
    const held = { ok: true, author: { person: "Pat PM", agent: "fake" }, sandbox: "guest", needsApproval: "host" };
    expect(contributor()).toEqual(held);
    // The host turning approval per run off frees editors' runs, never a contributor's.
    expect(contributor({ guests: { allowRuns: true, approveEachRun: false } })).toEqual(held);
    expect(contributor({ guests: { allowRuns: false, approveEachRun: false } })).toMatchObject({ ok: false, code: "runs-off" });
    expect(contributor({ locks: ["src/App.tsx:7"] })).toMatchObject({ ok: false, code: "locked", lock: "src/App.tsx:7" });
    for (const name of GUEST_DIRECT_EDITS) {
      const got = admitGuestCommand(root, controls(), {
        from: { person: "Pat PM", role: "contributor" },
        command: { name, input: { src: "src/App.tsx:7:7" } },
      });
      expect(got, name).toMatchObject({ ok: false, code: "contributor" });
      if (!got.ok) expect(got.reason).toMatch(/can't edit directly/);
    }
    // Host-only verbs stay host-only for contributors too.
    expect(
      admitGuestCommand(root, controls(), { from: { person: "Pat PM", role: "contributor" }, command: { name: "runs.approve", input: { id: "r" } } }),
    ).toMatchObject({
      ok: false,
      code: "host-only",
    });
  });

  it("admits every direct edit by its real name", () => {
    for (const name of GUEST_DIRECT_EDITS) expect(admitGuestCommand(root, controls(), env(name, { src: "src/App.tsx:7:7" })), name).toMatchObject({ ok: true });
  });

  it("refuses any command not on the allow-list, from editors and reviewers alike", () => {
    for (const name of [
      "session.undo",
      "session.revert",
      "runs.stop",
      "runs.cancel",
      "handoff.open",
      "edit.Undo",
      "edit.UNDO",
      "edit.revert",
      "edit.textedit",
      "runs.enqueue ",
      "",
      "__proto__",
      "constructor",
    ]) {
      expect(admitGuestCommand(root, controls(), env(name, {})), name).toMatchObject({ ok: false, code: "unknown-command" });
      expect(admitGuestCommand(root, controls(), env(name, {}, "reviewer")), name).toMatchObject({ ok: false, code: "unknown-command" });
    }
  });

  it("finds a locked location in any field: a move's from, edit.structure's srcs[], edit.wrap's items[].src, a run's marks", () => {
    const locked = controls({ locks: ["src/App.tsx:7"] });
    expect(admitGuestCommand(root, locked, env("edit.move", { from: "src/App.tsx:7:3", to: "src/App.tsx:3:1" }))).toMatchObject({
      ok: false,
      code: "locked",
      lock: "src/App.tsx:7",
    });
    expect(admitGuestCommand(root, locked, env("edit.structure", { op: "delete", srcs: ["src/App.tsx:3:1", "src/App.tsx:7:7"] }))).toMatchObject({
      ok: false,
      code: "locked",
    });
    expect(admitGuestCommand(root, locked, env("edit.wrap", { items: [{ src: "src/App.tsx:3:1" }, { src: "src/App.tsx:7" }] }))).toMatchObject({
      ok: false,
      code: "locked",
    });
    expect(admitGuestCommand(root, locked, env("runs.enqueue", { prompt: "x", targets: [{ marks: [{ src: "src/App.tsx:7:1" }] }] }))).toMatchObject({
      ok: false,
      code: "locked",
    });
    expect(admitGuestCommand(root, locked, env("edit.move", { from: "src/App.tsx:3:1", to: "src/App.tsx:4:1" }))).toMatchObject({ ok: true });
  });

  it("refuses a guest's undo: it would take back the host's step", () => {
    expect(admitGuestCommand(root, controls(), env("edit.undo", {}))).toMatchObject({ ok: false, code: "host-only" });
  });

  it("reads targets and keeps a guest's name to one bounded line", () => {
    expect(guestCommandTargets(root, { input: { selection: { src: "a.tsx:1:4", also: [{ src: "b.tsx:2" }, {}, null] }, prompt: "make it pop" } })).toEqual({
      targets: ["a.tsx:1", "b.tsx:2"],
      unresolved: [],
    });
    expect(guestCommandTargets(root, { input: {} })).toEqual({ targets: [], unresolved: [] });
    let deep: Record<string, unknown> = { src: "a.tsx:1" };
    for (let i = 0; i < 20; i++) deep = { x: deep };
    expect(() => guestCommandTargets(root, { input: deep })).toThrow(/too large/);
    expect(cleanGuestPerson("  Maya\nGuest\u0007 ")).toBe("Maya Guest");
    expect(cleanGuestPerson("x".repeat(500))).toHaveLength(MAX_GUEST_PERSON);
    expect(cleanGuestPerson("   ")).toBeNull();
    expect(() => guestAuthor({ person: "\n" })).toThrow(/name the person/);
  });
});

describe("a guest's direct edit can't change a locked element it doesn't name (#198, QA on PR #341)", () => {
  // fixture basic: src/App.tsx:12 is <p>3 invoices due</p>, inside <section> (7-16), inside <main> (5-17).
  const LOCK = "src/App.tsx:12";
  const locked = () => controls({ locks: [LOCK] });
  const before = () => readFileSync(join(root, "src/App.tsx"), "utf8");
  beforeEach(() => {
    cpSync(FIXTURE, root, { recursive: true });
  });

  it("refuses deleting or duplicating the locked element's parent, naming the lock, and writes nothing", () => {
    const text = before();
    for (const op of ["delete", "duplicate"]) {
      const got = admitGuestCommand(root, locked(), env("edit.structure", { op, srcs: ["src/App.tsx:7:7"] }));
      expect(got, op).toMatchObject({ ok: false, code: "locked", lock: LOCK });
      if (!got.ok) expect(got.reason).toContain(LOCK);
    }
    expect(before()).toBe(text);
  });

  it("refuses moving the locked element's parent (QA's src / target repro)", () => {
    expect(admitGuestCommand(root, locked(), env("edit.move", { src: "src/App.tsx:7:7", target: "src/App.tsx:6:7", where: "before" }))).toMatchObject({
      ok: false,
      code: "locked",
      lock: LOCK,
    });
  });

  it("refuses wrapping or unwrapping a parent, inserting into the locked element, and editing inside it", () => {
    expect(admitGuestCommand(root, locked(), env("edit.wrap", { items: [{ src: "src/App.tsx:6:7" }, { src: "src/App.tsx:7:7" }] }))).toMatchObject({
      ok: false,
      code: "locked",
      lock: LOCK,
    });
    expect(admitGuestCommand(root, locked(), env("edit.unwrap", { src: "src/App.tsx:5:5" }))).toMatchObject({ ok: false, code: "locked", lock: LOCK });
    // a lock on the section: an edit of its child changes it
    const section = controls({ locks: ["src/App.tsx:7"] });
    expect(admitGuestCommand(root, section, env("edit.textEdit", { src: "src/App.tsx:12:9", text: "Hi" }))).toMatchObject({
      ok: false,
      code: "locked",
      lock: "src/App.tsx:7",
    });
    expect(
      admitGuestCommand(
        root,
        section,
        env("edit.insert", { target: "src/App.tsx:13:9", where: "inside", component: { name: "Button", file: "src/Button.tsx" } }),
      ),
    ).toMatchObject({
      ok: false,
      code: "locked",
      lock: "src/App.tsx:7",
    });
  });

  it("still admits an edit beside the locked element, and one in another file", () => {
    expect(admitGuestCommand(root, locked(), env("edit.textEdit", { src: "src/App.tsx:6:7", text: "Bills" }))).toEqual({
      ok: true,
      author: { person: "Maya Guest" },
    });
    expect(admitGuestCommand(root, locked(), env("edit.structure", { op: "delete", srcs: ["src/App.tsx:13:9"] }))).toMatchObject({ ok: true });
    expect(admitGuestCommand(root, locked(), env("edit.link", { src: "src/App.tsx:6:7", href: "/bills" }))).toMatchObject({ ok: true });
    expect(guestEditTouchedLock(root, [LOCK], { input: { src: "src/Button.tsx:3:10" } })).toBeNull();
  });

  it("meets the lock however the parent's file is spelled", () => {
    for (const src of ["./src/App.tsx:7:7", "src/x/../App.tsx:7:7", join(root, "src/App.tsx:7:7")]) {
      expect(admitGuestCommand(root, locked(), env("edit.structure", { op: "delete", srcs: [src] })), src).toMatchObject({
        ok: false,
        code: "locked",
        lock: LOCK,
      });
    }
  });

  it("matches the real edits: what it admits leaves the lock untouched, QA's repro does touch it", async () => {
    const touched = (r: { diffs: FileDiff[] }, text: string) => touchedLocks([LOCK], new Map(r.diffs.map((d) => [d.file, { before: text, hunks: d.diff }])));
    const fresh = () => {
      rmSync(root, { recursive: true, force: true });
      cpSync(FIXTURE, root, { recursive: true });
      return before();
    };
    const deletes = ["src/App.tsx:5:5", "src/App.tsx:6:7", "src/App.tsx:7:7", "src/App.tsx:12:9", "src/App.tsx:13:9"];
    for (const src of deletes) {
      const text = fresh();
      const admitted = admitGuestCommand(root, locked(), env("edit.structure", { op: "delete", srcs: [src] })).ok;
      const r = await editJsxStructure(root, { op: "delete", srcs: [src] }).catch(() => null);
      if (admitted) expect(r && touched(r, text), src).toEqual([]);
    }
    {
      const text = fresh();
      const r = await editJsxStructure(root, { op: "delete", srcs: ["src/App.tsx:7:7"] });
      expect(touched(r, text)).toEqual([LOCK]);
    }
    const moves = [
      { src: "src/App.tsx:6:7", target: "src/App.tsx:7:7", where: "after" as const },
      { src: "src/App.tsx:7:7", target: "src/App.tsx:6:7", where: "before" as const },
      { src: "src/App.tsx:13:9", target: "src/App.tsx:12:9", where: "before" as const },
    ];
    for (const m of moves) {
      const text = fresh();
      const admitted = admitGuestCommand(root, locked(), env("edit.move", m)).ok;
      const r = await moveJsxElement(root, m).catch(() => null);
      if (admitted) expect(r && touched({ diffs: [r.diff] }, text), m.src).toEqual([]);
      // QA's move of the parent is refused (above) although git's diff of it may show the sibling moving instead:
      // the locked lines still shift, which is what refusing on the span catches.
    }
  });

  it("reads every element starting on the named line, not just the first: a column picks the second", async () => {
    mkdirSync(join(root, "src"), { recursive: true });
    const lines = [
      "export function Col() {",
      "  return (",
      "    <main>",
      "      <span /><div>",
      "        <p>locked</p>",
      "      </div>",
      "    </main>",
      "  );",
      "}",
      "",
    ];
    const file = lines.join("\n");
    writeFileSync(join(root, "src/Col.tsx"), file);
    const div = `src/Col.tsx:4:${lines[3]!.indexOf("<div>") + 1}`;
    const lock = controls({ locks: ["src/Col.tsx:5"] });
    expect(admitGuestCommand(root, lock, env("edit.structure", { op: "delete", srcs: [div] }))).toMatchObject({
      ok: false,
      code: "locked",
      lock: "src/Col.tsx:5",
    });
    // the real edit at that column does delete the locked <p>
    const r = await editJsxStructure(root, { op: "delete", srcs: [div] });
    expect(readFileSync(join(root, "src/Col.tsx"), "utf8")).not.toContain("locked");
    expect(touchedLocks(["src/Col.tsx:5"], new Map(r.diffs.map((d) => [d.file, { before: file, hunks: d.diff }])))).toEqual(["src/Col.tsx:5"]);
  });

  it("a guest run on the parent is not refused here: Ask first holds a run's step that touches a lock", () => {
    expect(admitGuestCommand(root, locked(), enqueue("editor", "src/App.tsx:7:7"))).toMatchObject({ ok: true });
  });
});

describe("a lock can't be stepped around by spelling the file another way (#198, QA on PR #341)", () => {
  const LOCK = "src/App.tsx:6"; // <h1>Invoices</h1>
  const locked = () => controls({ locks: [LOCK] });
  const textEdit = (src: string) => env("edit.textEdit", { src, text: "HACKED" });

  beforeEach(() => {
    cpSync(FIXTURE, root, { recursive: true });
    symlinkSync(join(root, "src", "App.tsx"), join(root, "src", "Alias.tsx"));
    symlinkSync(join(root, "src"), join(root, "lib"));
  });

  it("refuses every spelling that the edit resolves to the locked file, and names the lock as saved", () => {
    const app = realpathSync(join(root, "src", "App.tsx"));
    const spellings = [
      "src/App.tsx:6:7",
      "./src/App.tsx:6:7",
      "src/x/../App.tsx:6:7",
      "src/./App.tsx:6",
      "src//App.tsx:6:7",
      `${root}/src/App.tsx:6:7`,
      `${realpathSync(root)}/src/App.tsx:6`,
      "  src/App.tsx:6:7  ",
      "src\\App.tsx:6:7",
      "src/App.tsx:06:7",
      "src/Alias.tsx:6:7",
      "lib/App.tsx:6:7",
    ];
    for (const s of spellings) {
      // the edit itself would open the locked file (core editJsxText: parseSourceLocation, then resolveInsideRoot)
      expect(realpathSync(resolveInsideRoot(root, parseSourceLocation(s).file)), s).toBe(app);
      const got = admitGuestCommand(root, locked(), textEdit(s));
      expect(got, s).toMatchObject({ ok: false, code: "locked", lock: LOCK });
      expect(admitGuestCommand(root, locked(), enqueue("editor", s)), s).toMatchObject({ ok: false, code: "locked", lock: LOCK });
    }
  });

  it("case-folds, since a case-insensitive host (macOS, Windows) opens SRC/App.tsx as src/App.tsx", () => {
    for (const s of ["SRC/App.tsx:6:7", "src/app.tsx:6", "Src/APP.TSX:6:1"]) {
      expect(admitGuestCommand(root, locked(), textEdit(s)), s).toMatchObject({ ok: false, code: "locked", lock: LOCK });
    }
    expect(guestLocationKey(root, "SRC/App.tsx:6:7")).toBe(guestLocationKey(root, "src/App.tsx:6"));
  });

  it("fails closed: a location that does not resolve inside the project refuses the command", () => {
    const outside = mkdtempSync(join(tmpdir(), "inspa-guests-out-"));
    try {
      writeFileSync(join(outside, "x.tsx"), "export const x = 1;\n");
      symlinkSync(join(outside, "x.tsx"), join(root, "src", "Out.tsx"));
      for (const s of ["../x.tsx:1", "src/../../x.tsx:3", "/etc/hosts:1", `${outside}/x.tsx:1:1`, "src/Out.tsx:1", "src/App.tsx\0:6", ".:6", "./:6"]) {
        const got = admitGuestCommand(root, controls(), textEdit(s));
        expect(got, JSON.stringify(s)).toMatchObject({ ok: false, code: "bad-location", location: s });
        // also when it hides in a field admission does not know, or next to an unlocked target
        expect(
          admitGuestCommand(root, controls(), env("edit.wrap", { items: [{ src: "src/App.tsx:7:7" }], extra: { deep: [s] } })),
          JSON.stringify(s),
        ).toMatchObject({ ok: false, code: "bad-location" });
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("still admits other lines and files, and prompt text that only ends like a location", () => {
    for (const s of ["src/App.tsx:7:7", "./src/Button.tsx:6", "src/Missing.tsx:6"]) {
      expect(admitGuestCommand(root, locked(), textEdit(s)), s).toMatchObject({ ok: true });
    }
    expect(
      admitGuestCommand(root, locked(), {
        ...enqueue("editor", "src/App.tsx:7:7"),
        command: { name: "runs.enqueue", input: { prompt: "make it pop at 12:30", selection: { src: "src/App.tsx:7:7" } } },
      }),
    ).toMatchObject({ ok: true });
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
    const admitted = admitGuestCommand(root, readAgentControls(root), enqueue("editor"));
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
