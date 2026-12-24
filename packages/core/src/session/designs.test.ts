// Designs on a real git repo, the app in a subfolder of it (a monorepo): separate from each other and from the user.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  compareDesigns,
  copyChange,
  createDesign,
  designsUnavailable,
  designUpdates,
  designWorktree,
  listDesigns,
  newPrototypes,
  removeDesign,
  spareDesigns,
  takeSpare,
  uncommittedWork,
  updateDesign,
} from "./designs.js";
import { checkpoint, goTo, recordHandoff, renameSession, SessionConflictError, undo, type CheckpointInput, type Session } from "./session.js";
import { defaultRunner } from "../handoff.js";
import { handoffSession } from "./handoff.js";
import { sessionScreens } from "./status.js";

let top: string;
let root: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
const write = (dir: string, file: string, text: string) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");
const list = (n: number, changed: Record<number, string> = {}) => Array.from({ length: n }, (_, i) => changed[i] ?? `line ${i}`).join("\n") + "\n";
const edit = async (s: Session, file: string, text: string, route = "/") => {
  write(s.root, file, text);
  await checkpoint(s, { kind: "text", summary: `edit ${file}`, src: `${file}:1`, route });
};
/** Everything of the user's that must be the same byte for byte. */
const users = () => ({
  index: readFileSync(join(top, ".git", "index")).toString("hex"),
  head: read(top, ".git/HEAD"),
  commit: git(top, "rev-parse", "HEAD"),
  exclude: read(top, ".git/info/exclude"),
  config: read(top, ".git/config"),
  status: git(top, "--no-optional-locks", "status", "--porcelain=v2", "--branch", "--untracked-files=all"),
  stashes: git(top, "stash", "list", "--format=%H %gs"),
  staged: read(root, "staged.txt"),
  dirty: read(root, "dirty.txt"),
  untracked: read(root, "untracked.txt"),
  dependency: read(top, "node_modules/dep/index.js"),
});

beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "inspa designs-"));
  root = join(top, "apps", "web");
  git(top, "init", "-q", "-b", "main");
  git(top, "config", "core.autocrlf", "false");
  // The user's own hook must not run for a design.
  write(top, ".git/hooks/post-checkout", "#!/bin/sh\nexit 1\n");
  write(root, "package.json", "{}");
  write(root, "app.txt", list(20));
  write(root, "dirty.txt", "committed\n");
  write(root, "staged.txt", "committed\n");
  write(top, "packages/ui/button.txt", "one\n");
  write(top, ".gitignore", ".env.local\nnode_modules/\n");
  git(top, "add", "-A");
  git(top, "commit", "-qm", "init");
  write(root, "dirty.txt", "stashed\n");
  git(top, "stash", "push", "-qm", "mine");
  write(root, "dirty.txt", "mine\n");
  write(root, "staged.txt", "mine\n");
  git(top, "add", join(root, "staged.txt"));
  write(root, "untracked.txt", "mine\n");
  write(root, ".env.local", "PORT_NAME=x\n");
  write(top, "node_modules/dep/index.js", "real\n");
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

it("keeps designs apart from each other and leaves the user's branch, index, stash and files alone", async () => {
  const before = users();
  expect((await uncommittedWork(root)).sort()).toEqual(["dirty.txt", "staged.txt", "untracked.txt"]);
  const a = await createDesign(root, { name: "Calmer header", pages: ["/invoices"] });
  const b = await createDesign(root, { name: "Calmer header" });
  expect([a.design!.branch, b.design!.branch]).toEqual(["inspa/calmer-header", "inspa/calmer-header-2"]);
  // From the last commit, with the ignored settings file the app needs and nothing uncommitted.
  expect(read(a.root, "dirty.txt")).toBe("committed\n");
  expect(existsSync(join(a.root, "untracked.txt"))).toBe(false);
  expect(read(a.root, ".env.local")).toBe("PORT_NAME=x\n");

  await edit(a, "app.txt", list(20, { 2: "from a" }), "/invoices");
  await edit(b, "app.txt", list(20, { 2: "from b" }), "/invoices");
  await edit(b, "new.txt", "b only\n", "/customers");
  expect(read(a.root, "app.txt")).not.toContain("from b");
  expect(existsSync(join(a.root, "new.txt"))).toBe(false);
  // The branch holds the design's current step, whichever that is.
  const branch = (file: string) => git(top, "show", `inspa/calmer-header-2:apps/web/${file}`);
  expect(branch("new.txt")).toBe("b only\n");
  await goTo(b, 1);
  expect(existsSync(join(b.root, "new.txt"))).toBe(false);
  expect(() => branch("new.txt")).toThrow();
  await goTo(b, 2);
  expect(git(designWorktree(root, a), "status", "--porcelain")).toBe(" M apps/web/app.txt\n");

  // A restart: the same designs, from disk.
  await renameSession(a, "Quiet header");
  const again = await listDesigns(root);
  expect(again.map((s) => [s.name, s.design!.slug, s.cur, sessionScreens(s)])).toEqual([
    ["Quiet header", "calmer-header", 1, ["/invoices"]],
    ["Calmer header", "calmer-header-2", 2, ["/invoices", "/customers"]],
  ]);

  const compared = await compareDesigns(again[0], again[1]);
  expect(compared.pages.map((p) => [p.page, p.differences.map((d) => [d.what, d.a?.steps, d.b?.steps])])).toEqual([
    ["/invoices", [["Part of the page", [1], [1]]]],
    ["/customers", [["Part of the page", undefined, [2]]]],
  ]);

  for (const s of again) await removeDesign(root, s);
  expect(await listDesigns(root)).toEqual([]);
  expect(git(top, "for-each-ref", "refs/inspa", "refs/heads/inspa")).toBe("");
  expect(git(top, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  expect(users()).toEqual(before);
});

it("copies a design with its changes, also the ones that are not a step yet", async () => {
  const a = await createDesign(root, { name: "One" });
  await edit(a, "app.txt", list(20, { 2: "from a" }));
  write(a.root, "inspa/drafts/idea/A.tsx", "export default () => null;\n");
  expect(await newPrototypes(a)).toEqual(["idea"]);
  const copy = await createDesign(root, { name: "One copy", from: a });
  expect(copy.cur).toBe(1);
  expect(read(copy.root, "app.txt")).toContain("from a");
  expect(await newPrototypes(copy)).toEqual(["idea"]);
  await edit(copy, "app.txt", list(20, { 2: "from copy" }));
  expect(read(a.root, "app.txt")).toContain("from a");
  // The step they share is not a difference.
  expect((await compareDesigns(a, copy)).pages).toMatchObject([{ page: "/", differences: [{ what: "Part of the page", b: { steps: [2] } }] }]);
  // Deleting the copy leaves the source's steps.
  await removeDesign(root, copy);
  await goTo((await listDesigns(root))[0]!, 0);
  expect(read(a.root, "app.txt")).toBe(list(20));
});

it("updates from the user's branch, and changes nothing on a conflict", async () => {
  const s = await createDesign(root, { name: "Header" });
  await edit(s, "app.txt", list(20, { 2: "mine" }));
  expect(await designUpdates(s)).toEqual({ baseRef: "main", commits: 0, pages: [], files: [] });
  const land = (file: string, text: string) => {
    write(top, file, text);
    git(top, "commit", "-qm", file, "--", join(top, file));
  };
  land("apps/web/app.txt", list(20, { 15: "theirs" }));
  land("packages/ui/button.txt", "two\n");
  const before = users();
  expect(await designUpdates(s)).toMatchObject({ commits: 2, files: ["app.txt"] });
  expect(await updateDesign(s)).toEqual(["app.txt", "packages/ui/button.txt"]);
  expect(read(s.root, "app.txt")).toBe(list(20, { 2: "mine", 15: "theirs" }));
  expect(read(designWorktree(root, s), "packages/ui/button.txt")).toBe("two\n");
  expect(git(designWorktree(root, s), "status", "--porcelain")).toBe(" M apps/web/app.txt\n");
  expect((await designUpdates(s)).commits).toBe(0);
  // Its steps still work on the new base.
  await goTo(s, 0);
  expect(read(s.root, "app.txt")).toBe(list(20, { 15: "theirs" }));
  await goTo(s, 1);
  expect(users()).toEqual(before);

  land("apps/web/app.txt", list(20, { 2: "clash", 15: "theirs" }));
  const saved = JSON.stringify(s);
  const error = await updateDesign(s).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(SessionConflictError);
  expect((error as SessionConflictError).files).toEqual(["app.txt"]);
  expect(JSON.stringify(s)).toBe(saved);
  expect(read(s.root, "app.txt")).toBe(list(20, { 2: "mine", 15: "theirs" }));
});

it("hands off on the design's branch, and a later one leaves the base's new commits out of the pull request", { timeout: 60_000 }, async () => {
  const remote = join(top, "remote.git");
  git(top, "init", "-q", "--bare", remote);
  git(top, "remote", "add", "origin", remote);
  git(top, "push", "-q", "origin", "main");
  const s = await createDesign(root, { name: "Header" });
  const send = async () => {
    const r = await handoffSession(s, {
      baseRef: "main",
      push: true,
      run: (cmd, args, o) => (cmd === "gh" ? Promise.resolve({ code: 127, stdout: "", stderr: "no gh" }) : defaultRunner(cmd, args, o)),
    });
    expect(r).toMatchObject({ branch: "inspa/header", pushed: true });
    await recordHandoff(s, { branch: r.branch });
  };
  await edit(s, "app.txt", list(20, { 2: "mine" }));
  await send();
  const sent = git(top, "rev-parse", "inspa/header");
  await edit(s, "app.txt", list(20, { 2: "mine", 5: "more" }));
  expect(git(top, "rev-parse", "inspa/header")).toBe(sent); // it is the pull request's now
  write(root, "app.txt", list(20, { 15: "theirs" }));
  git(top, "commit", "-qm", "theirs", "--", join(root, "app.txt"));
  await updateDesign(s);
  await send();
  const changed = git(top, "diff", "main...origin/inspa/header");
  expect(changed).toContain("+more");
  expect(changed).not.toContain("+theirs");
  git(top, "merge-base", "--is-ancestor", sent.trim(), "origin/inspa/header"); // added to, not rewritten
});

it("deletes a design through a linked node_modules without touching the real one", async () => {
  const s = await createDesign(root, { name: "Linked" });
  const worktree = designWorktree(root, s);
  symlinkSync(join(top, "node_modules"), join(worktree, "node_modules"), "junction");
  expect(read(worktree, "node_modules/dep/index.js")).toBe("real\n");
  await removeDesign(root, s);
  expect(existsSync(worktree)).toBe(false);
  expect(read(top, "node_modules/dep/index.js")).toBe("real\n");
});

it("says why a project can't have designs", async () => {
  const plain = mkdtempSync(join(tmpdir(), "inspa-plain-"));
  expect((await designsUnavailable(plain))?.reason).toBe("no-git");
  git(plain, "init", "-q");
  expect((await designsUnavailable(plain))?.reason).toBe("no-commits");
  expect(await listDesigns(plain)).toEqual([]);
  expect(await designsUnavailable(root)).toBeUndefined();
  rmSync(plain, { recursive: true, force: true });
});

it("says what differs in words, and copies a change into another design as one step", async () => {
  const a = await createDesign(root, { name: "One" });
  const page = (h: string, cls: string) => `<main>\n  <h1>${h}</h1>\n${list(10)}  <button class="${cls}">Go</button>\n</main>\n`;
  await edit(a, "page.tsx", page("Hi", "x"));
  const b = await createDesign(root, { name: "Two", from: a });
  const step = async (s: Session, code: string, c: Omit<CheckpointInput, "kind"> & { kind: "text" | "inspector" }) => {
    write(s.root, "page.tsx", code);
    await checkpoint(s, { route: "/", ...c });
  };
  const src = "page.tsx:13:3#b50f";
  await step(a, page("Hello", "x"), { kind: "text", prompt: 'Text: "Hi" → "Hello"', src: "page.tsx:2:3" });
  await step(a, page("Hello", "y"), { kind: "inspector", prompt: "Main button · Fill · accent → ink", src });
  await step(a, page("Hello", "z"), { kind: "inspector", prompt: "Main button · Corners · none → full", src });
  await step(b, page("Hey", "x"), { kind: "text", prompt: 'Text: "Hi" → "Hey"', src: "page.tsx:2:3" });
  const rows = async () => (await compareDesigns(a, b)).pages[0]?.differences ?? [];
  expect(await rows()).toMatchObject([
    { what: "h1", a: { text: "Hello" }, b: { text: "Hey" } },
    { what: "Main button", a: { text: "Fill: ink, Corners: full", steps: [3, 4] } },
  ]);
  await copyChange(b, { from: a, steps: [3, 4], over: [] });
  expect(read(b.root, "page.tsx")).toBe(page("Hey", "z"));
  await expect(copyChange(b, { from: a, steps: [2], over: [] })).rejects.toThrow(SessionConflictError);
  await copyChange(b, { from: a, steps: [2], over: [2] });
  expect(read(b.root, "page.tsx")).toBe(page("Hello", "z"));
  expect(await rows()).toEqual([]);
  // Undo takes the copy back out.
  await undo(b);
  expect(read(b.root, "page.tsx")).toBe(page("Hey", "z"));
  for (const s of [a, b]) await removeDesign(root, s);
});

it("a prototype's picture, which Inspa keeps by itself, is no one's edit and no difference", async () => {
  const a = await createDesign(root, { name: "A" });
  const b = await createDesign(root, { name: "B" });
  const saved = () => checkpoint(a, { kind: "manual", summary: "Edits made outside Inspa" });
  write(a.root, "inspa/drafts/remind/shots/A.png", "png");
  write(a.root, "inspa/drafts/remind/intent.md", "# Remind\n");
  await saved();
  expect((await compareDesigns(a, b)).pages).toEqual([]);
  write(a.root, "inspa/drafts/remind/shots/A.png", "png 2");
  write(a.root, "app.txt", list(20, { 3: "by hand" }));
  await saved();
  const [page] = (await compareDesigns(a, b)).pages;
  expect(page!.differences.map((d) => [d.what, d.a?.steps])).toEqual([["Edits made outside Inspa", [2]]]);
});

it("gives a design made ahead to the first change as if it was made then", async () => {
  const s = await createDesign(root, { name: "New design", spare: true });
  expect([await listDesigns(root), (await spareDesigns(root)).map((d) => d.id)]).toEqual([[], [s.id]]);
  expect(git(top, "branch", "--list", "inspa/*")).toBe("");
  // The app's own build writes a file while it waits, and the user changes a setting.
  write(s.root, "package.json", '{"by":"the build"}');
  write(top, ".env.local", "KEY=now\n");
  expect(await takeSpare(root, s, "Mine")).toBe(true);
  expect([(await listDesigns(root)).map((d) => d.name), await spareDesigns(root)]).toEqual([["Mine"], []]);
  expect(read(designWorktree(root, s), ".env.local")).toBe("KEY=now\n");
  await edit(s, "app.txt", list(20, { 3: "changed" }));
  expect(git(s.root, "diff", "--name-only", s.checkpoints[0]!.sha, s.checkpoints[1]!.sha).trim()).toBe("apps/web/app.txt");
  await undo(s);
  expect([read(s.root, "app.txt"), read(s.root, "package.json")]).toEqual([list(20), '{"by":"the build"}']);
  await expect(takeSpare(root, s, "Again")).rejects.toThrow("in use already");

  const old = await createDesign(root, { name: "New design", spare: true });
  git(top, "commit", "-q", "--allow-empty", "-m", "main moved");
  expect(await takeSpare(root, old, "Late")).toBe(false);
});
