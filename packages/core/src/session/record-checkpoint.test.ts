// recordCheckpoint (#13): a commit made elsewhere (a run landing) becomes the session's next step.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkpoint, createSession, loadSession, onStepAdded, recordCheckpoint, SessionMovedError, undo } from "./session.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-record-cp-"));
  writeFileSync(join(root, "note.txt"), "v0\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A commit on top of `parent` with note.txt holding `text`, made without touching the working tree. */
function commitOn(parent: string, text: string): string {
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: text, encoding: "utf8" }).trim();
  const tree = execFileSync("git", ["mktree"], { cwd: root, input: `100644 blob ${blob}\tnote.txt\n`, encoding: "utf8" }).trim();
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit-tree", tree, "-p", parent, "-m", "run"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
}

describe("recordCheckpoint", () => {
  it("records the commit as the next step and moves the ref; the working tree is untouched", async () => {
    const s = await createSession(root, { name: "Runs" });
    const base = s.checkpoints[0]!.sha;
    const sha = commitOn(base, "v1\n");
    const cp = await recordCheckpoint(s, { kind: "prompt", prompt: "run" }, sha, base);
    expect(cp.sha).toBe(sha);
    expect(s.cur).toBe(1);
    expect(git(root, "rev-parse", s.ref)).toBe(sha);
    expect(readFileSync(join(root, "note.txt"), "utf8")).toBe("v0\n");
    expect((await loadSession(root, s.id)).checkpoints.map((c) => c.sha)).toEqual([base, sha]);
  });

  it("refuses when the session moved since the commit's parent, and records nothing", async () => {
    const s = await createSession(root, { name: "Runs" });
    const base = s.checkpoints[0]!.sha;
    writeFileSync(join(root, "note.txt"), "by hand\n");
    const hand = await checkpoint(s, { kind: "manual" });
    await expect(recordCheckpoint(s, { kind: "prompt" }, commitOn(base, "v1\n"), base)).rejects.toBeInstanceOf(SessionMovedError);
    expect(s.checkpoints.map((c) => c.sha)).toEqual([base, hand.sha]);
    expect(git(root, "rev-parse", s.ref)).toBe(hand.sha);
  });

  it("tells the step listeners once, with the new step's number (#12: the daemon publishes step.added)", async () => {
    const s = await createSession(root, { name: "Runs" });
    const base = s.checkpoints[0]!.sha;
    const heard: [string, number][] = [];
    const stop = onStepAdded((t, n) => heard.push([t.id, n]));
    try {
      await recordCheckpoint(s, { kind: "prompt", prompt: "run" }, commitOn(base, "v1\n"), base);
      // A refused record (the session moved) adds no step and tells no one.
      await expect(recordCheckpoint(s, { kind: "prompt" }, commitOn(base, "v2\n"), base)).rejects.toBeInstanceOf(SessionMovedError);
    } finally {
      stop();
    }
    expect(heard).toEqual([[s.id, 1]]);
  });

  it("keeps what was undone, like checkpoint", async () => {
    const s = await createSession(root, { name: "Runs" });
    writeFileSync(join(root, "note.txt"), "v1\n");
    await checkpoint(s, { kind: "manual" });
    await undo(s);
    const base = s.checkpoints[0]!.sha;
    const sha = commitOn(base, "v2\n");
    await recordCheckpoint(s, { kind: "prompt" }, sha, base);
    expect(s.checkpoints.map((c) => c.back)).toEqual([undefined, undefined, 0, undefined]);
    const tree = (c: string) => execFileSync("git", ["rev-parse", `${c}^{tree}`], { cwd: root, encoding: "utf8" });
    expect(tree(s.checkpoints[3]!.sha)).toBe(tree(sha));
    execFileSync("git", ["merge-base", "--is-ancestor", s.checkpoints[1]!.sha, s.ref], { cwd: root });
  });
});
