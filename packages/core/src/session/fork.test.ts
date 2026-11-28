// Fork session (#493): branch a session from any step, switch between forks, nothing lost.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, runEdit } from "../index.js";
import {
  checkpoint,
  createSession,
  deleteSession,
  filesBetween,
  forkSession,
  listSessions,
  loadSession,
  SessionBusyError,
  SessionConflictError,
  switchSession,
  undo,
  type Session,
} from "./session.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

let root: string;
const read = (p: string) => readFileSync(join(root, p), "utf8");
const write = (p: string, c: string) => writeFileSync(join(root, p), c);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-fork-test-"));
  cpSync(FIXTURE, root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  write("note.txt", "v0\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A session with two steps: note.txt v1, then v2. */
async function twoSteps(): Promise<Session> {
  const s = await createSession(root, { name: "Invoice polish" });
  write("note.txt", "v1\n");
  await checkpoint(s, { kind: "prompt", prompt: "one" });
  write("note.txt", "v2\n");
  await checkpoint(s, { kind: "prompt", prompt: "two" });
  return s;
}

describe("forkSession", () => {
  it("shares history up to the step, with its own ref and metadata; the original is untouched", async () => {
    const s = await twoSteps();
    const before = readFileSync(join(root, ".inspa", "sessions", `${s.id}.json`), "utf8");
    const refBefore = git(root, "rev-parse", s.ref).trim();

    const f = await forkSession(root, s.id, { atStep: 1 });
    expect(f.id).not.toBe(s.id);
    expect(f.ref).not.toBe(s.ref);
    expect(f.base).toBe(s.base);
    expect(f.cur).toBe(1);
    expect(f.checkpoints.map((c) => c.sha)).toEqual(s.checkpoints.slice(0, 2).map((c) => c.sha));
    expect(f.checkpoints[1]!.prompt).toBe("one");
    expect(f.forkedFrom).toEqual({ id: s.id, step: 1 });
    expect(f.name).toBe("Invoice polish (fork from step 1)");
    expect(git(root, "rev-parse", f.ref).trim()).toBe(s.checkpoints[1]!.sha);

    // Original: same metadata file, same ref, files on disk not moved.
    expect(readFileSync(join(root, ".inspa", "sessions", `${s.id}.json`), "utf8")).toBe(before);
    expect(git(root, "rev-parse", s.ref).trim()).toBe(refBefore);
    expect(read("note.txt")).toBe("v2\n");
    expect((await loadSession(root, f.id)).checkpoints).toHaveLength(2);
    expect((await listSessions(root)).map((x) => x.id).sort()).toEqual([s.id, f.id].sort());

    // Forking again from the same step gets a distinct default name.
    expect((await forkSession(root, s.id, { atStep: 1 })).name).toBe("Invoice polish (fork from step 1) #2");
    expect((await forkSession(root, s.id, { atStep: 1 })).name).toBe("Invoice polish (fork from step 1) #3");
  });

  it("defaults to the current step, takes a name, and rejects a bad step", async () => {
    const s = await twoSteps();
    await undo(s);
    const f = await forkSession(root, s.id, { name: "Darker" });
    expect(f.cur).toBe(1);
    expect(f.checkpoints).toHaveLength(2);
    expect(f.name).toBe("Darker");
    await expect(forkSession(root, s.id, { atStep: 9 })).rejects.toThrow(RangeError);
  });
});

describe("switchSession", () => {
  it("moves the files between forks; each keeps working independently", async () => {
    const s = await twoSteps();
    const f = await forkSession(root, s.id, { atStep: 1 });
    await switchSession(s, f);
    expect(read("note.txt")).toBe("v1\n");
    expect(f.activeAt).toBeTruthy();

    // A different step on the fork; the original's step 2 is still there.
    write("note.txt", "fork\n");
    write("extra.txt", "only in the fork\n");
    await checkpoint(f, { kind: "prompt", prompt: "other way" });
    expect(f.checkpoints).toHaveLength(3);
    const orig = await loadSession(root, s.id);
    expect(orig.checkpoints.map((c) => c.prompt ?? null)).toEqual([null, "one", "two"]);
    expect(orig.cur).toBe(2);

    await switchSession(f, orig);
    expect(read("note.txt")).toBe("v2\n");
    expect(existsSync(join(root, "extra.txt"))).toBe(false);

    // Undo in the original doesn't touch the fork.
    await undo(orig);
    expect(read("note.txt")).toBe("v1\n");
    const fork = await loadSession(root, f.id);
    expect(fork.cur).toBe(2);
    expect(fork.checkpoints[2]!.prompt).toBe("other way");

    await switchSession(orig, fork);
    expect(read("note.txt")).toBe("fork\n");
    expect(read("extra.txt")).toBe("only in the fork\n");
  });

  it("refuses over hand edits, changing nothing", async () => {
    const s = await twoSteps();
    const f = await forkSession(root, s.id, { atStep: 0 });
    write("note.txt", "by hand\n");
    await expect(switchSession(s, f)).rejects.toBeInstanceOf(SessionConflictError);
    expect(read("note.txt")).toBe("by hand\n");
    expect(f.activeAt).toBeUndefined();
  });

  it("refuses while an edit is running", async () => {
    const s = await twoSteps();
    const f = await forkSession(root, s.id, { atStep: 1 });
    const job = runEdit({ root, selection: { src: "src/App.tsx:7:7", component: "App" }, prompt: "x", agent: new FakeAgent({ delayMs: 300 }) });
    await expect(switchSession(s, f)).rejects.toBeInstanceOf(SessionBusyError);
    await job.result;
  });

  it("deleteSession removes a fork's ref and metadata only", async () => {
    const s = await twoSteps();
    const f = await forkSession(root, s.id, { atStep: 1 });
    await deleteSession(f);
    expect(git(root, "for-each-ref", "refs/inspa/sessions/").trim().split("\n")).toHaveLength(1);
    expect((await listSessions(root)).map((x) => x.id)).toEqual([s.id]);
  });
});

describe("filesBetween", () => {
  it("lists the files a switch rewrites and removes", async () => {
    const s = await twoSteps();
    const f = await forkSession(root, s.id, { atStep: 1 });
    await switchSession(s, f);
    write("extra.txt", "x\n");
    await checkpoint(f, { kind: "prompt", prompt: "add" });
    expect(await filesBetween(f, s)).toEqual({ restored: ["note.txt"], removed: ["extra.txt"] });
  });
});
