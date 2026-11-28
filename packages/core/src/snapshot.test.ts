import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, UndoConflictError, changedSince, recordEdit, restore, snapshot } from "./index.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const read = (f: string) => readFile(join(dir, f), "utf8");
const state = () => ({
  status: git("status", "--porcelain=v1", "-uall"),
  staged: git("diff", "--cached"),
  unstaged: git("diff"),
  stashes: git("stash", "list"),
  head: git("rev-parse", "HEAD"),
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-snap-"));
  await cp(FIXTURE, dir, { recursive: true });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "-qm", "init");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const fakeEdit = (file = "src/App.tsx", line = 6) =>
  new FakeAgent().run({ prompt: "x", context: { target: { file, line } } }, { cwd: dir });

describe("snapshot / restore", () => {
  it("undoes a FakeAgent edit and leaves the user's other uncommitted work untouched", async () => {
    // The user's own work in progress: an unstaged edit, a staged edit, an untracked file.
    await writeFile(join(dir, "src/Button.tsx"), (await read("src/Button.tsx")) + "// user wip\n");
    await writeFile(join(dir, "src/tokens.css"), (await read("src/tokens.css")) + "/* staged */\n");
    git("add", "src/tokens.css");
    await writeFile(join(dir, "notes.md"), "user notes\n");
    const app = await read("src/App.tsx");
    const before = state();

    const snap = await snapshot(dir);
    expect(state()).toEqual(before); // snapshot itself touches nothing
    await fakeEdit();
    expect(await read("src/App.tsx")).toContain('data-inspa-edit="a"');
    const edit = await recordEdit(snap);
    expect(await changedSince(edit)).toEqual(["src/App.tsx"]);

    // The user keeps working on other files after the edit, too.
    await writeFile(join(dir, "notes.md"), "user notes\nmore\n");

    const result = await restore(edit);
    expect(result).toEqual({ restored: ["src/App.tsx"], removed: [] });
    expect(await read("src/App.tsx")).toBe(app);
    expect(await read("src/Button.tsx")).toContain("// user wip");
    expect(await read("src/tokens.css")).toContain("/* staged */");
    expect(await read("notes.md")).toBe("user notes\nmore\n");
    expect(state().staged).toBe(before.staged);
    expect(state().unstaged).toBe(before.unstaged);
    expect(state().stashes).toBe("");
    expect(state().head).toBe(before.head);
  });

  it("restores the user's uncommitted version of a file the agent then edited", async () => {
    const mine = (await read("src/App.tsx")).replace("Invoices", "My Invoices");
    await writeFile(join(dir, "src/App.tsx"), mine);
    const edit = await recordEdit(await snapshot(dir).then(async (s) => (await fakeEdit(), s)));
    expect(await read("src/App.tsx")).not.toBe(mine);
    await restore(edit);
    expect(await read("src/App.tsx")).toBe(mine);
  });

  it("deletes files the agent created and recreates files it deleted", async () => {
    const button = await read("src/Button.tsx");
    const snap = await snapshot(dir);
    await mkdir(join(dir, "src/new/deep"), { recursive: true });
    await writeFile(join(dir, "src/new/deep/Card.tsx"), "export const Card = () => null;\n");
    await unlink(join(dir, "src/Button.tsx"));
    const edit = await recordEdit(snap);

    const result = await restore(edit);
    expect(result).toEqual({ restored: ["src/Button.tsx"], removed: ["src/new/deep/Card.tsx"] });
    expect(await read("src/Button.tsx")).toBe(button);
    expect(existsSync(join(dir, "src/new"))).toBe(false); // empty dirs it created are gone
    expect(git("status", "--porcelain")).toBe("");
  });

  it("refuses to clobber a change the user made to an agent-edited file after the edit", async () => {
    const snap = await snapshot(dir);
    await fakeEdit();
    await writeFile(join(dir, "src/new.ts"), "agent\n");
    const edit = await recordEdit(snap);
    const touched = (await read("src/App.tsx")) + "// designer tweak\n";
    await writeFile(join(dir, "src/App.tsx"), touched);

    const err = await restore(edit).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UndoConflictError);
    expect((err as UndoConflictError).files).toEqual(["src/App.tsx"]);
    expect((err as Error).message).toMatch(/src\/App\.tsx changed after the agent's edit/);
    // Nothing was reverted, not even the non-conflicting file.
    expect(await read("src/App.tsx")).toBe(touched);
    expect(await read("src/new.ts")).toBe("agent\n");
  });

  it("refuses when the user deleted a file the agent created", async () => {
    const snap = await snapshot(dir);
    await writeFile(join(dir, "src/new.ts"), "agent\n");
    const edit = await recordEdit(snap);
    await unlink(join(dir, "src/new.ts"));
    await expect(restore(edit)).rejects.toThrow(UndoConflictError);
  });

  it("restores CRLF files byte-for-byte, even with autocrlf and text=auto", async () => {
    git("config", "core.autocrlf", "true");
    await writeFile(join(dir, ".gitattributes"), "* text=auto\n");
    const crlf = "export function Total() {\r\n  return <p className=\"total\">Total</p>;\r\n}\r\n";
    await writeFile(join(dir, "src/Total.tsx"), crlf);
    git("add", "-A");
    git("commit", "-qm", "crlf");
    await writeFile(join(dir, "src/Total.tsx"), crlf); // keep CRLF in the working tree

    const snap = await snapshot(dir);
    await fakeEdit("src/Total.tsx", 2);
    const edited = await readFile(join(dir, "src/Total.tsx"));
    expect(edited.toString()).toContain("data-inspa-edit");
    expect(edited.toString()).toContain("\r\n");
    await restore(await recordEdit(snap));
    expect(await readFile(join(dir, "src/Total.tsx"))).toEqual(Buffer.from(crlf));
  });

  it("accepts native (backslash on Windows) and trailing-separator roots; keys use forward slashes", async () => {
    const snap = await snapshot(dir + sep);
    expect(Object.keys(snap.before)).toContain("src/App.tsx");
    expect(Object.keys(snap.before).every((p) => !p.includes("\\"))).toBe(true);
    await mkdir(join(dir, "src", "a b"), { recursive: true });
    await writeFile(join(dir, "src", "a b", "ü.tsx"), "x\n");
    const edit = await recordEdit(snap);
    expect(await changedSince(edit)).toEqual(["src/a b/ü.tsx"]);
    await restore(edit);
    expect(existsSync(join(dir, "src", "a b"))).toBe(false);
  });

  it("is JSON-serialisable, so the server can keep it between requests", async () => {
    const original = await read("src/App.tsx");
    const snap = await snapshot(dir);
    await fakeEdit();
    const stored = JSON.parse(JSON.stringify(await recordEdit(snap)));
    await restore(stored);
    expect(await read("src/App.tsx")).toBe(original);
  });

  it("without recordEdit, reverts everything changed since the snapshot", async () => {
    const original = await read("src/App.tsx");
    const snap = await snapshot(dir);
    await fakeEdit();
    expect(await changedSince(snap)).toEqual(["src/App.tsx"]);
    await restore(snap);
    expect(await read("src/App.tsx")).toBe(original);
  });

  it("ignores gitignored files", async () => {
    await writeFile(join(dir, ".gitignore"), "dist/\n");
    await mkdir(join(dir, "dist"));
    const snap = await snapshot(dir);
    await writeFile(join(dir, "dist/out.js"), "built\n");
    expect(await changedSince(await recordEdit(snap))).toEqual([]);
  });

  it("works when the root is a subdirectory of the repo (an app inside a monorepo, #107)", async () => {
    const app = join(dir, "apps", "web");
    await cp(FIXTURE, app, { recursive: true });
    git("add", "-A");
    git("commit", "-qm", "add app");
    const original = await readFile(join(app, "src/App.tsx"), "utf8");
    const snap = await snapshot(app);
    expect(Object.keys(snap.before)).toContain("src/App.tsx");
    await new FakeAgent().run({ prompt: "x", context: { target: { file: "src/App.tsx", line: 6 } } }, { cwd: app });
    const edit = await recordEdit(snap);
    expect(await changedSince(edit)).toEqual(["src/App.tsx"]);
    await restore(edit);
    expect(await readFile(join(app, "src/App.tsx"), "utf8")).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("errors clearly outside a git repository", async () => {
    const plain = await mkdtemp(join(tmpdir(), "inspa-nogit-"));
    try {
      await expect(snapshot(plain)).rejects.toThrow(/needs a git repository/);
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });
});
