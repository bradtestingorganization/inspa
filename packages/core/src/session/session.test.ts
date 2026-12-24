import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkpoint,
  createSession,
  diff,
  dropStep,
  goBackTo,
  goTo,
  listSessions,
  liveSteps,
  loadSession,
  redo,
  renameSession,
  resetToStart,
  SessionConflictError,
  stepDiff,
  undo,
  type Session,
} from "./session.js";
import { revertedBy } from "./turns.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// Paths with spaces and CRLF content throughout (Windows-safe, no shell).
const CRLF = "src/my file.txt";
const SP = "with space/Button.tsx";

let repo: string;
let root: string;

/** Everything a session must never touch. */
function userState(dir: string) {
  return {
    head: git(dir, "rev-parse", "HEAD"),
    symbolic: git(dir, "symbolic-ref", "HEAD"),
    index: git(dir, "ls-files", "-s"),
    staged: git(dir, "diff", "--cached", "--name-status"),
    stash: git(dir, "stash", "list"),
    branches: git(dir, "branch", "-a", "--format=%(refname) %(objectname)"),
  };
}

// Building the repo takes ~10 git processes (seconds on a loaded CI box), so each layout is built once per
// file and every test gets its own copy of it (#401).
const templates = new Map<string, string>();

function setupRepo(subdir = ""): void {
  let template = templates.get(subdir);
  if (!template) {
    template = buildRepo(subdir);
    templates.set(subdir, template);
  }
  repo = mkdtempSync(join(tmpdir(), "inspa-session-test-"));
  cpSync(template, repo, { recursive: true });
  root = join(repo, subdir);
}

afterAll(() => {
  for (const t of templates.values()) rmSync(t, { recursive: true, force: true });
});

function buildRepo(subdir: string): string {
  const repo = mkdtempSync(join(tmpdir(), "inspa-session-template-"));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "config", "core.autocrlf", "false");
  const root = join(repo, subdir);
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "with space"), { recursive: true });
  writeFileSync(join(root, CRLF), "line one\r\nline two\r\nline three\r\n");
  writeFileSync(join(root, SP), "export const color = 'blue';\n");
  writeFileSync(join(root, "staged.txt"), "v1\n");
  writeFileSync(join(repo, "outside.txt"), "outside\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  // A stash, a second branch and a staged change: all must survive every operation.
  writeFileSync(join(root, "staged.txt"), "stashed\n");
  git(repo, "stash", "-q");
  git(repo, "branch", "feature");
  writeFileSync(join(root, "staged.txt"), "staged v2\n");
  git(root, "add", "staged.txt");
  return repo;
}

const read = (p: string) => readFileSync(join(root, p), "utf8");
const write = (p: string, c: string) => writeFileSync(join(root, p), c);

describe("sessions", () => {
  let before: ReturnType<typeof userState>;
  let s: Session;

  beforeEach(async () => {
    setupRepo();
    before = userState(repo);
    s = await createSession(root, { name: "Invoice polish" });
  });
  afterEach(() => {
    expect(userState(repo)).toEqual(before);
    rmSync(repo, { recursive: true, force: true });
  });

  /** Three steps: CRLF edit, new file in a spaced dir, edit of the spaced file. */
  async function threeSteps() {
    write(CRLF, "line one\r\nline TWO\r\nline three\r\n");
    await checkpoint(s, { kind: "prompt", prompt: "shout line two", src: `${CRLF}:2` });
    expect(userState(repo)).toEqual(before);
    write("with space/New Thing.tsx", "export const x = 1;\r\n");
    await checkpoint(s, { kind: "inspector", summary: "add thing" });
    write(SP, "export const color = 'red';\n");
    await checkpoint(s, { kind: "manual" });
    expect(userState(repo)).toEqual(before);
  }

  it("stores checkpoints on a private ref, with checkpoint 0's parent at HEAD", async () => {
    await threeSteps();
    expect(s.checkpoints).toHaveLength(4);
    expect(s.cur).toBe(3);
    expect(git(repo, "rev-parse", s.ref).trim()).toBe(s.checkpoints[3].sha);
    expect(git(repo, "rev-parse", `${s.checkpoints[0].sha}^`).trim()).toBe(s.base);
    expect(s.base).toBe(before.head.trim());
    for (let i = 1; i < 4; i++) expect(git(repo, "rev-parse", `${s.checkpoints[i].sha}^`).trim()).toBe(s.checkpoints[i - 1].sha);
    expect(git(repo, "status", "--porcelain")).not.toMatch(/\.inspa/);
    expect(existsSync(join(root, ".inspa", "sessions", `${s.id}.json`))).toBe(true);
  });

  it("persists a step's agent usage and loads it back; steps without one have none (#995)", async () => {
    const usage = { provider: "claude", model: "opus", inputTokens: 1234, outputTokens: 56, costUsd: 0.0123 };
    write(CRLF, "line one\r\nline 2\r\nline three\r\n");
    await checkpoint(s, { kind: "prompt", prompt: "make it 2", src: `${CRLF}:2`, usage });
    write(SP, "export const color = 'blue';\n");
    await checkpoint(s, { kind: "inspector", summary: "colour" });
    const loaded = await loadSession(root, s.id);
    expect(loaded.checkpoints[1]!.usage).toEqual(usage);
    expect(loaded.checkpoints[2]).not.toHaveProperty("usage");
    expect(loaded.checkpoints[0]).not.toHaveProperty("usage");
  });

  it("sees a same-size hand edit made right after a checkpoint (cached index, #657)", async () => {
    write(SP, "export const color = 'red1';\n");
    await checkpoint(s, { kind: "manual" });
    write(SP, "export const color = 'red2';\n"); // same size, same second
    expect(await undo(s)).toBe(true); // seen: kept as a step of its own, and taken back
    expect(read(SP)).toBe("export const color = 'red1';\n");
    expect((await stepDiff(s, 2)).map((d) => d.diff)).toEqual([expect.stringContaining("+export const color = 'red2';")]);
  });

  it("records a prototype screen (a draft, #28) deleted with its whole folder (#657)", async () => {
    const proto = "inspa/drafts/billing/A.tsx";
    mkdirSync(join(root, "inspa/drafts/billing"), { recursive: true });
    write(proto, "export default function Billing() { return null; }\n");
    await checkpoint(s, { kind: "prompt", prompt: "billing screen" });
    expect((await stepDiff(s, 1)).map((d) => [d.file, d.status])).toEqual([[proto, "added"]]);
    rmSync(join(root, "inspa/drafts"), { recursive: true });
    await checkpoint(s, { kind: "manual" });
    expect((await stepDiff(s, 2)).map((d) => [d.file, d.status])).toEqual([[proto, "deleted"]]);
    expect(await undo(s)).toBe(true);
    expect(read(proto)).toBe("export default function Billing() { return null; }\n");
  });

  it("undo x2, redo, and a new checkpoint keeps what was undone", async () => {
    await threeSteps();
    expect(await undo(s)).toBe(true);
    expect(read(SP)).toBe("export const color = 'blue';\n");
    expect(await undo(s)).toBe(true);
    expect(existsSync(join(root, "with space/New Thing.tsx"))).toBe(false);
    expect(existsSync(join(root, "with space"))).toBe(true);
    expect(read(CRLF)).toBe("line one\r\nline TWO\r\nline three\r\n");
    expect(s.cur).toBe(1);
    expect(userState(repo)).toEqual(before);

    expect(await redo(s)).toBe(true);
    expect(read("with space/New Thing.tsx")).toBe("export const x = 1;\r\n");
    expect(s.cur).toBe(2);

    write(SP, "export const color = 'green';\n");
    await checkpoint(s, { kind: "prompt", prompt: "green" });
    expect(s.checkpoints).toHaveLength(6);
    expect(s.checkpoints[4]).toMatchObject({ kind: "revert", back: 2, reverts: [3] });
    expect(s.checkpoints[5]!.prompt).toBe("green");
    expect(liveSteps(s)).toEqual([1, 2, 5]);
    expect(await redo(s)).toBe(false);
    expect(git(repo, "rev-parse", s.ref).trim()).toBe(s.checkpoints[5]!.sha);

    // Undo and redo step over what was undone before.
    expect(await undo(s)).toBe(true);
    expect([s.cur, read(SP)]).toEqual([2, "export const color = 'blue';\n"]);
    expect(await undo(s)).toBe(true);
    expect(s.cur).toBe(1);
    expect(await redo(s)).toBe(true);
    expect(await redo(s)).toBe(true);
    expect([s.cur, read(SP)]).toEqual([5, "export const color = 'green';\n"]);

    await goTo(s, 0);
    expect(read(CRLF)).toBe("line one\r\nline two\r\nline three\r\n");
    expect(await undo(s)).toBe(false);
  });

  it("what was undone is still in the repo after git cleans up, and can be gone back to", async () => {
    write(SP, "export const color = 'one';\n");
    await checkpoint(s, { kind: "prompt", prompt: "one" });
    write(SP, "export const color = 'two';\n");
    await checkpoint(s, { kind: "prompt", prompt: "two" });
    const undone = s.checkpoints.slice(1).map((c) => c.sha);
    await undo(s);
    await undo(s);
    write(SP, "export const color = 'three';\n");
    await checkpoint(s, { kind: "inspector", summary: "three" });
    git(repo, "gc", "--prune=now", "--quiet");
    for (const sha of undone) git(repo, "cat-file", "-e", sha);
    expect(liveSteps(s)).toEqual([4]);
    expect([...revertedBy(s).keys()].sort()).toEqual([1, 2]);

    // Back to the undone one, then a change from there: what stands is that line, not the one it left.
    expect(await goBackTo(s, 2)).toBe(4);
    expect(read(SP)).toBe("export const color = 'two';\n");
    expect(await redo(s)).toBe(false);
    write(SP, "export const color = 'four';\n");
    await checkpoint(s, { kind: "inspector", summary: "four" });
    expect(liveSteps(s)).toEqual([1, 2, 6]);
    expect([...revertedBy(s).keys()].sort()).toEqual([3, 4]);
    expect((await stepDiff(s, 6))[0]!.diff).toContain("-export const color = 'two';");
  });

  it("a file saved outside Inspa is never in the way of undo and redo, and what was saved stays", async () => {
    write(SP, "a\nb\nc\nd\ne\nf\ng\nh\n");
    await checkpoint(s, { kind: "inspector", summary: "Letters" });
    write(SP, "a\nB\nc\nd\ne\nf\ng\nh\n");
    await checkpoint(s, { kind: "prompt", prompt: "capital B" });
    write(SP, "a\nB\nc\nd\ne\nf\ng\nmine\n"); // another line of the same file
    expect(await undo(s)).toBe(true);
    expect(read(SP)).toBe("a\nb\nc\nd\ne\nf\ng\nmine\n");
    expect(await redo(s)).toBe(true);
    expect(read(SP)).toBe("a\nB\nc\nd\ne\nf\ng\nmine\n");
    // Saved between the undo and the redo.
    await undo(s);
    write(SP, "a\nb\nc\nd\ne\nf\ng\nmore\n");
    expect(await redo(s)).toBe(true);
    expect(read(SP)).toBe("a\nB\nc\nd\ne\nf\ng\nmore\n");
    expect(s.checkpoints[s.cur]!.prompt).toBe("capital B");
    expect(await undo(s)).toBe(true);
    expect(read(SP)).toBe("a\nb\nc\nd\ne\nf\ng\nmore\n");
  });

  it("undo takes back your change, not what the app wrote by itself after it", async () => {
    const s = await createSession(root, { name: "Outside" });
    const was = read(SP);
    const first = read(CRLF);
    write(SP, was + "// mine\n");
    await checkpoint(s, { kind: "inspector", summary: "Mine" });
    write(CRLF, first + "generated\n");
    await checkpoint(s, { kind: "manual", summary: "Edits made outside Inspa" });
    write(SP, was + "// mine\n// again\n");
    await checkpoint(s, { kind: "inspector", summary: "Again" });
    await undo(s);
    expect(read(SP)).toBe(was + "// mine\n");
    await undo(s);
    expect([read(SP), read(CRLF), s.cur]).toEqual([was, first + "generated\n", 0]);
    await redo(s);
    expect([read(SP), read(CRLF), s.cur]).toEqual([was + "// mine\n", first + "generated\n", 2]);
    await redo(s);
    expect(read(SP)).toContain("again");
  });

  it("undo/redo write each file in one step: a reader never sees it missing or empty (props.spec Undo flake)", async () => {
    const file = join(root, SP);
    const a = "export const color = 'blue';\n".repeat(2000);
    const b = "export const color = 'red';\n".repeat(2000);
    write(SP, a);
    await checkpoint(s, { kind: "manual" });
    write(SP, b);
    await checkpoint(s, { kind: "manual" });
    // A reader in another thread, like the app's Vite dev server reading on a watch event.
    const stop = new Int32Array(new SharedArrayBuffer(4));
    const reader = new Worker(
      `const { readFileSync } = require("node:fs");
       const { workerData: { file, a, b, stop } } = require("node:worker_threads");
       const bad = new Set();
       let reads = 0;
       while (!Atomics.load(stop, 0)) {
         let t;
         try { t = readFileSync(file, "utf8"); } catch (e) { t = e.code; }
         reads++;
         if (t !== a && t !== b) bad.add(t.length > 40 ? t.length + " chars" : JSON.stringify(t));
       }
       require("node:worker_threads").parentPort.postMessage({ reads, bad: [...bad] });`,
      { eval: true, workerData: { file, a, b, stop } },
    );
    const result = new Promise<{ reads: number; bad: string[] }>((ok) => reader.once("message", ok));
    for (let i = 0; i < 15; i++) {
      expect(await undo(s)).toBe(true);
      expect(await redo(s)).toBe(true);
    }
    Atomics.store(stop, 0, 1);
    const { reads, bad } = await result;
    await reader.terminate();
    expect(reads).toBeGreaterThan(0);
    expect(bad).toEqual([]);
    expect(read(SP)).toBe(b);
  });

  it.skipIf(process.platform === "win32")("undo keeps a file's permissions and follows the tree's executable bit", async () => {
    const tool = join(root, "src/tool.sh");
    writeFileSync(tool, "#!/bin/sh\necho 1\n");
    chmodSync(tool, 0o640);
    await checkpoint(s, { kind: "manual" });
    writeFileSync(tool, "#!/bin/sh\necho 2\n");
    await checkpoint(s, { kind: "manual" });
    expect(await undo(s)).toBe(true);
    expect(readFileSync(tool, "utf8")).toBe("#!/bin/sh\necho 1\n");
    expect(statSync(tool).mode & 0o777).toBe(0o640);
  });

  it("goTo refuses to overwrite hand edits and changes nothing", async () => {
    await threeSteps();
    write(SP, "export const color = 'hand-picked';\n");
    write("untouched by step.txt", "mine\n");
    const err = await goTo(s, 2).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionConflictError);
    expect((err as SessionConflictError).files).toEqual([SP]);
    expect(read(SP)).toBe("export const color = 'hand-picked';\n");
    expect(s.cur).toBe(3);
    // Hand edits to files the move doesn't touch are fine and kept.
    write(SP, "export const color = 'red';\n");
    await goTo(s, 2);
    expect(read("untouched by step.txt")).toBe("mine\n");
    expect(read(SP)).toBe("export const color = 'blue';\n");
  });

  describe("resetToStart (Reset to main / Start over)", () => {
    it("puts every file back to the start: the steps, and the edits that never became a step; a copy is kept; the steps stay in History", async () => {
      await threeSteps();
      // An edit outside any step (a hand edit, a save by the dev server): goTo(0) would refuse here.
      write(SP, "export const color = 'hand-picked';\n");
      write("mine.txt", "the person's own new file\n");
      const report = await resetToStart(s);
      expect(read(SP)).toBe("export const color = 'blue';\n");
      expect(read(CRLF)).toBe("line one\r\nline two\r\nline three\r\n");
      expect(existsSync(join(root, "with space/New Thing.tsx"))).toBe(false);
      // The person's own file, which the session never added, is left.
      expect(read("mine.txt")).toBe("the person's own new file\n");
      expect(report.restored).toEqual([CRLF, SP].sort());
      expect(report.removed).toEqual(["with space/New Thing.tsx"]);
      // What was discarded is recoverable, byte for byte.
      expect(report.recovered).toMatch(/^\.inspa\/recovered\/.+-reset$/);
      expect(readFileSync(join(root, report.recovered!, SP), "utf8")).toBe("export const color = 'hand-picked';\n");
      expect(readFileSync(join(root, report.recovered!, "with space/New Thing.tsx"), "utf8")).toBe("export const x = 1;\r\n");
      // History keeps its steps: the session is at the start and Redo brings the first one back.
      expect(s.cur).toBe(0);
      expect(s.checkpoints).toHaveLength(4);
      await redo(s);
      expect(read(CRLF)).toBe("line one\r\nline TWO\r\nline three\r\n");
    });

    it("also resets at step 0, where goTo(0) does nothing: an edit made with no step recorded", async () => {
      write(SP, "export const color = 'edited outside a step';\n");
      expect(s.cur).toBe(0);
      await goTo(s, 0);
      expect(read(SP)).toBe("export const color = 'edited outside a step';\n");
      const report = await resetToStart(s);
      expect(read(SP)).toBe("export const color = 'blue';\n");
      expect(report.restored).toEqual([SP]);
    });

    it("with nothing to put back it says so and writes no copy", async () => {
      expect(await resetToStart(s)).toEqual({ restored: [], removed: [] });
      expect(existsSync(join(root, ".inspa", "recovered"))).toBe(false);
    });
  });

  it("diff and stepDiff return per-file unified diffs", async () => {
    await threeSteps();
    const d1 = await stepDiff(s, 1);
    expect(d1).toHaveLength(1);
    expect(d1[0]).toMatchObject({ file: CRLF, status: "modified", added: 1, removed: 1, line: 2 });
    expect(d1[0].diff).toContain("+line TWO");
    const d2 = await stepDiff(s, 2);
    expect(d2[0]).toMatchObject({ file: "with space/New Thing.tsx", status: "added", added: 1 });
    const all = await diff(s, 0, 3);
    expect(all.map((f) => f.file).sort()).toEqual([CRLF, SP, "with space/New Thing.tsx"].sort());
    const back = await diff(s, 3, 0);
    expect(back.find((f) => f.file === "with space/New Thing.tsx")?.status).toBe("deleted");
  });

  it("dropStep (clean) rebuilds later checkpoints without the step", async () => {
    await threeSteps();
    await dropStep(s, 1);
    expect(s.checkpoints).toHaveLength(3);
    expect(s.cur).toBe(2);
    expect(read(CRLF)).toBe("line one\r\nline two\r\nline three\r\n");
    expect(read(SP)).toBe("export const color = 'red';\n");
    expect(read("with space/New Thing.tsx")).toBe("export const x = 1;\r\n");
    expect(s.checkpoints.map((c) => c.kind)).toEqual(["manual", "inspector", "manual"]);
    expect((await stepDiff(s, 1))[0].file).toBe("with space/New Thing.tsx");
    expect(git(repo, "rev-parse", s.ref).trim()).toBe(s.checkpoints[2].sha);
    // The rebuilt chain is linked properly.
    expect(git(repo, "rev-parse", `${s.checkpoints[2].sha}^`).trim()).toBe(s.checkpoints[1].sha);
    await undo(s);
    await undo(s);
    expect(existsSync(join(root, "with space/New Thing.tsx"))).toBe(false);
  });

  it("dropStep of a step before the current position leaves an undone tail alone", async () => {
    await threeSteps();
    await goTo(s, 1);
    await dropStep(s, 3);
    expect(s.checkpoints).toHaveLength(3);
    expect(s.cur).toBe(1);
    expect(read(CRLF)).toBe("line one\r\nline TWO\r\nline three\r\n");
    await goTo(s, 2);
    expect(read(SP)).toBe("export const color = 'blue';\n");
  });

  it("dropStep (conflicting) throws and leaves the session unchanged", async () => {
    write(SP, "export const color = 'red';\n");
    await checkpoint(s, { kind: "prompt", prompt: "red" });
    write(SP, "export const color = 'dark red';\n");
    await checkpoint(s, { kind: "prompt", prompt: "darker" });
    const snapshot = JSON.parse(JSON.stringify(s)) as Session;
    const ref = git(repo, "rev-parse", s.ref);
    const err = await dropStep(s, 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionConflictError);
    expect((err as SessionConflictError).files).toEqual([SP]);
    expect(s).toEqual(snapshot);
    expect(git(repo, "rev-parse", s.ref)).toBe(ref);
    expect(read(SP)).toBe("export const color = 'dark red';\n");
    expect(await loadSession(root, s.id)).toEqual(snapshot);
  });

  it("dropStep refuses when the working tree has hand edits it would overwrite", async () => {
    await threeSteps();
    write(CRLF, "my own words\r\n");
    const snapshot = JSON.parse(JSON.stringify(s)) as Session;
    await expect(dropStep(s, 1)).rejects.toBeInstanceOf(SessionConflictError);
    expect(s).toEqual(snapshot);
    expect(read(CRLF)).toBe("my own words\r\n");
    write(CRLF, "line one\r\nline TWO\r\nline three\r\n");
  });

  it("survives a reload from disk and lists sessions", async () => {
    await threeSteps();
    await undo(s);
    const loaded = await loadSession(root, s.id);
    expect(loaded).toEqual(s);
    await redo(loaded);
    expect(read(SP)).toBe("export const color = 'red';\n");
    const other = await createSession(root, { name: "Second" });
    const list = await listSessions(root);
    expect(list.map((x) => x.id)).toEqual([s.id, other.id]);
    expect(list[0].cur).toBe(3);
    await expect(loadSession(root, "../evil")).rejects.toThrow(/Invalid session id/);
    await expect(loadSession(root, "nope")).rejects.toThrow(/No session/);
    git(repo, "update-ref", "-d", other.ref);
    await expect(loadSession(root, other.id)).rejects.toThrow(/missing/);
    expect((await listSessions(root)).map((x) => x.id)).toEqual([s.id]);
  });

  it("renames a session on disk, and refuses an empty name", async () => {
    await renameSession(s, "  Invoice polish  ");
    expect(s.name).toBe("Invoice polish");
    expect((await loadSession(root, s.id)).name).toBe("Invoice polish");
    await expect(renameSession(s, "   ")).rejects.toThrow(/empty/);
    expect(s.name).toBe("Invoice polish");
  });

  it("rejects out-of-range checkpoints", async () => {
    await expect(goTo(s, 5)).rejects.toBeInstanceOf(RangeError);
    await expect(dropStep(s, 0)).rejects.toBeInstanceOf(RangeError);
    await expect(stepDiff(s, 0)).rejects.toBeInstanceOf(RangeError);
  });
});

describe("sessions in a subdirectory root", () => {
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("only snapshots and rewrites files under root", async () => {
    setupRepo("apps/my app");
    const before = userState(repo);
    const s = await createSession(root, { name: "sub" });
    write(SP, "export const color = 'red';\n");
    writeFileSync(join(repo, "outside.txt"), "changed outside\n");
    await checkpoint(s, { kind: "prompt", prompt: "red" });
    expect((await stepDiff(s, 1)).map((f) => f.file)).toEqual([SP]);
    await undo(s);
    expect(read(SP)).toBe("export const color = 'blue';\n");
    expect(readFileSync(join(repo, "outside.txt"), "utf8")).toBe("changed outside\n");
    expect(userState(repo)).toEqual(before);
  });
});
