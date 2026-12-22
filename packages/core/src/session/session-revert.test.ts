import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkpoint, createSession, revertSteps, SessionConflictError, undo, redo, type Session } from "./session.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

let root: string;
let s: Session;
const read = (p: string) => readFileSync(join(root, p), "utf8");
const write = (p: string, c: string) => writeFileSync(join(root, p), c);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-revert-test-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  git(root, "config", "core.autocrlf", "false");
  mkdirSync(join(root, "src"), { recursive: true });
  write("src/a.css", ":root {\n  --brand: blue;\n}\n");
  write("src/Page.tsx", "one\ntwo\nthree\nfour\nfive\nsix\nseven\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  s = await createSession(root, { name: "Revert" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("revertSteps (Changes, Undo this change)", () => {
  it("undoes an earlier step as a new step and keeps the later ones", async () => {
    write("src/a.css", ":root {\n  --brand: red;\n}\n");
    await checkpoint(s, { kind: "tokens", summary: "brand red" });
    write("src/Page.tsx", "one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n");
    await checkpoint(s, { kind: "prompt", prompt: "shout seven", route: "/" });
    write("src/New.tsx", "new\n");
    await checkpoint(s, { kind: "prompt", prompt: "add file" });

    const cp = await revertSteps(s, [1], { kind: "revert", summary: "Undid change 1" });
    expect(cp.kind).toBe("revert");
    expect(s.cur).toBe(4);
    expect(s.checkpoints).toHaveLength(5);
    expect(read("src/a.css")).toBe(":root {\n  --brand: blue;\n}\n");
    expect(read("src/Page.tsx")).toContain("SEVEN");
    expect(existsSync(join(root, "src/New.tsx"))).toBe(true);
    expect(git(root, "rev-parse", s.ref).trim()).toBe(s.checkpoints[4]!.sha);

    // Linear undo of the revert brings the change back; redo undoes it again.
    await undo(s);
    expect(read("src/a.css")).toContain("red");
    await redo(s);
    expect(read("src/a.css")).toContain("blue");
  });

  it("undoes one hand edit on a line a later one also changed, and all of them leave the file as it was", async () => {
    const lines = (cls: string) => `one\n<Button${cls}>Go</Button>\nthree\n`;
    const start = read("src/Page.tsx");
    write("src/Page.tsx", lines(' className="bg-ink"'));
    await checkpoint(s, { kind: "inspector", summary: "fill" });
    write("src/Page.tsx", lines(' className="bg-ink rounded-full"'));
    await checkpoint(s, { kind: "inspector", summary: "corners" });
    write("src/Page.tsx", lines(' className="bg-ink rounded-full font-bold"'));
    await checkpoint(s, { kind: "inspector", summary: "weight" });
    await revertSteps(s, [2], { kind: "revert", summary: "Undid corners", reverts: [2] });
    expect(read("src/Page.tsx")).toBe(lines(' className="bg-ink font-bold"'));
    await revertSteps(s, [4, 3, 2, 1], { kind: "revert", summary: "Undid all" });
    expect(read("src/Page.tsx")).toBe(start);
  });

  it("undoes several steps at once, including one that added a file", async () => {
    write("src/Page.tsx", "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n");
    await checkpoint(s, { kind: "prompt", prompt: "1" });
    write("src/New.tsx", "new\n");
    await checkpoint(s, { kind: "prompt", prompt: "2" });
    write("src/Page.tsx", "ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n");
    await checkpoint(s, { kind: "prompt", prompt: "3" });

    await revertSteps(s, [1, 2], { kind: "revert" });
    expect(read("src/Page.tsx")).toBe("one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n");
    expect(existsSync(join(root, "src/New.tsx"))).toBe(false);
  });

  it("refuses with the files when a later step changed the same lines, and changes nothing", async () => {
    write("src/Page.tsx", "one\nTWO\nthree\nfour\nfive\nsix\nseven\n");
    await checkpoint(s, { kind: "prompt", prompt: "1" });
    write("src/Page.tsx", "one\nTWO!\nthree\nfour\nfive\nsix\nseven\n");
    await checkpoint(s, { kind: "prompt", prompt: "2" });
    const snapshot = JSON.parse(JSON.stringify(s)) as Session;
    const ref = git(root, "rev-parse", s.ref);

    const err = await revertSteps(s, [1], { kind: "revert" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionConflictError);
    expect((err as SessionConflictError).files).toEqual(["src/Page.tsx"]);
    expect((err as Error).message).toMatch(/Can't undo change 1/);
    expect(s).toEqual(snapshot);
    expect(git(root, "rev-parse", s.ref)).toBe(ref);
    expect(read("src/Page.tsx")).toBe("one\nTWO!\nthree\nfour\nfive\nsix\nseven\n");
  });

  it("records hand edits first, so the revert step holds only the undo", async () => {
    write("src/Page.tsx", "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n");
    await checkpoint(s, { kind: "prompt", prompt: "1" });
    write("src/a.css", ":root {\n  --brand: green;\n}\n");
    await revertSteps(s, [1], { kind: "revert" });
    expect(s.checkpoints.map((c) => c.kind)).toEqual(["manual", "prompt", "manual", "revert"]);
    expect(read("src/Page.tsx")).toMatch(/^one/);
    expect(read("src/a.css")).toContain("green");
  });

  it("refuses steps that are undone or out of range, and a change already gone", async () => {
    write("src/Page.tsx", "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n");
    await checkpoint(s, { kind: "prompt", prompt: "1" });
    await expect(revertSteps(s, [0], { kind: "revert" })).rejects.toThrow(RangeError);
    await expect(revertSteps(s, [2], { kind: "revert" })).rejects.toThrow(RangeError);
    await revertSteps(s, [1], { kind: "revert" });
    await expect(revertSteps(s, [1], { kind: "revert" })).rejects.toThrow(/Nothing to undo/);
    expect(s.cur).toBe(2);
  });
});
