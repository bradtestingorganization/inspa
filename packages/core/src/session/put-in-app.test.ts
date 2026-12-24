// Putting a design in the user's own folder, on a real git repo with the app in a subfolder of it.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDesign, removeDesign, updateDesign } from "./designs.js";
import { isInApp, planPutIn, putInApp, takeOut } from "./put-in-app.js";
import { checkpoint, SessionConflictError, undo, type Session } from "./session.js";

let top: string;
let root: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: top, encoding: "utf8" });
const write = (dir: string, file: string, text: string | Buffer) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const read = (dir: string, file: string) => readFileSync(join(dir, file), "utf8");
const list = (changed: Record<number, string> = {}) => Array.from({ length: 20 }, (_, i) => changed[i] ?? `line ${i}`).join("\n") + "\n";
const edit = async (s: Session, files: Record<string, string | Buffer | null>) => {
  for (const [f, text] of Object.entries(files)) {
    if (text === null) rmSync(join(s.root, f));
    else write(s.root, f, text);
  }
  await checkpoint(s, { kind: "text", summary: "edit" });
};
/** Git's side of the user's folder, which stays as it was. */
const gits = () => [readFileSync(join(top, ".git/index")).toString("hex"), git("rev-parse", "HEAD"), git("symbolic-ref", "HEAD"), git("stash", "list")];

beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), "inspa put in-"));
  root = join(top, "apps", "web");
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  write(root, "package.json", "{}");
  write(root, "app.txt", list());
  write(root, "old/gone.txt", "old\n");
  write(root, "[id]/page.txt", "page\n");
  write(root, "logo.bin", Buffer.from([0, 1, 2]));
  write(root, "other.txt", "other\n");
  git("add", "-A");
  git("commit", "-qm", "init");
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

it("writes new, changed and removed files, commits nothing, and takes them all out again", async () => {
  write(root, "other.txt", "my work\n");
  git("add", "-A");
  const s = await createDesign(root, { name: "One" });
  await edit(s, { "app.txt": list({ 2: "design" }), "new/a.txt": "new\n", "old/gone.txt": null, "[id]/page.txt": "changed\n" });
  write(s.root, "inspa/drafts/idea/A.tsx", "export default () => null;\n");
  await checkpoint(s, { kind: "prompt", component: "Prototype", summary: "a prototype" });
  const before = gits();
  expect(await planPutIn(root, s)).toEqual({
    files: [
      { file: "[id]/page.txt", change: "changed" },
      { file: "app.txt", change: "changed" },
      { file: "new/a.txt", change: "added" },
      { file: "old/gone.txt", change: "deleted" },
    ],
  });
  expect(await isInApp(root, s)).toBe(false);

  expect(await putInApp(root, s)).toEqual(["[id]/page.txt", "app.txt", "new/a.txt", "old/gone.txt"]);
  expect([read(root, "app.txt"), read(root, "new/a.txt"), existsSync(join(root, "old")), read(root, "other.txt")]).toEqual([
    list({ 2: "design" }),
    "new\n",
    false,
    "my work\n",
  ]);
  expect(existsSync(join(root, "inspa"))).toBe(false);
  expect(gits()).toEqual(before);
  expect(await isInApp(root, s)).toBe(true);
  expect(await planPutIn(root, s)).toMatchObject({ files: [], last: { files: expect.arrayContaining(["app.txt"]) } });

  // It can still be undone after git cleaned up.
  git("gc", "-q", "--prune=now");
  await takeOut(root, s);
  expect([read(root, "app.txt"), existsSync(join(root, "new")), read(root, "old/gone.txt")]).toEqual([list(), false, "old\n"]);
  expect(gits()[1]).toBe(before[1]);
  expect((await planPutIn(root, s)).last).toBeUndefined();
  expect(await takeOut(root, s)).toEqual([]);
  await removeDesign(root, s);
  expect(git("for-each-ref", "refs/inspa")).toBe("");
});

it("keeps uncommitted work and new commits in the same files, when putting in and when taking out", async () => {
  const s = await createDesign(root, { name: "One" });
  await edit(s, { "app.txt": list({ 2: "design" }) });
  write(root, "app.txt", list({ 9: "committed later" }));
  git("commit", "-qam", "moved on");
  write(root, "app.txt", list({ 9: "committed later", 15: "not committed" }));
  expect((await planPutIn(root, s)).files).toEqual([{ file: "app.txt", change: "changed", merged: true }]);
  await putInApp(root, s);
  expect(read(root, "app.txt")).toBe(list({ 2: "design", 9: "committed later", 15: "not committed" }));
  write(root, "app.txt", list({ 2: "design", 9: "committed later", 15: "not committed", 18: "since" }));
  await takeOut(root, s);
  expect(read(root, "app.txt")).toBe(list({ 9: "committed later", 15: "not committed", 18: "since" }));
});

it("writes nothing while both changed the same lines, then only what was picked", async () => {
  const s = await createDesign(root, { name: "One" });
  await edit(s, { "app.txt": list({ 2: "design", 12: "design too" }), "other.txt": "design\n", "logo.bin": Buffer.from([0, 9]), "both.txt": "design\n" });
  const mine = { "app.txt": list({ 2: "mine", 17: "mine too" }), "both.txt": "mine\n" };
  for (const [f, t] of Object.entries(mine)) write(root, f, t);
  write(root, "logo.bin", Buffer.from([0, 5]));
  rmSync(join(root, "other.txt"));
  expect((await planPutIn(root, s)).files).toEqual([
    { file: "app.txt", change: "changed", clash: "lines" },
    { file: "both.txt", change: "changed", clash: "both-added" },
    { file: "logo.bin", change: "changed", clash: "whole" },
    { file: "other.txt", change: "added", clash: "deleted-here" },
  ]);
  const refused = await putInApp(root, s, { picks: { "app.txt": "design" } }).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(SessionConflictError);
  expect((refused as SessionConflictError).files).toEqual(["both.txt", "logo.bin", "other.txt"]);
  expect([read(root, "app.txt"), read(root, "both.txt")]).toEqual(Object.values(mine));

  expect(await putInApp(root, s, { picks: { "app.txt": "design", "both.txt": "mine", "logo.bin": "design", "other.txt": "mine" } })).toEqual([
    "app.txt",
    "logo.bin",
  ]);
  expect(read(root, "app.txt")).toBe(list({ 2: "design", 12: "design too", 17: "mine too" }));
  expect([read(root, "both.txt"), existsSync(join(root, "other.txt")), [...readFileSync(join(root, "logo.bin"))]]).toEqual(["mine\n", false, [0, 9]]);
  // What was picked is not asked again.
  expect((await planPutIn(root, s)).files).toEqual([]);
  await takeOut(root, s);
  expect([read(root, "app.txt"), read(root, "both.txt")]).toEqual(Object.values(mine));
});

it("puts in only what is new the next time, and undoes one time at a time", async () => {
  const s = await createDesign(root, { name: "One" });
  await edit(s, { "app.txt": list({ 2: "first" }) });
  await putInApp(root, s);
  // The person goes on from the design's own line.
  write(root, "app.txt", list({ 2: "first, then mine" }));
  await edit(s, { "app.txt": list({ 2: "first", 10: "second" }), "new.txt": "x\n" });
  expect(await isInApp(root, s)).toBe(false);
  expect((await planPutIn(root, s)).files).toEqual([
    { file: "app.txt", change: "changed", merged: true },
    { file: "new.txt", change: "added" },
  ]);
  await putInApp(root, s);
  expect(read(root, "app.txt")).toBe(list({ 2: "first, then mine", 10: "second" }));
  // Undone in the design: the next time takes it out of the app too.
  await undo(s);
  await putInApp(root, s);
  expect([read(root, "app.txt"), existsSync(join(root, "new.txt"))]).toEqual([list({ 2: "first, then mine" }), false]);
  await takeOut(root, s);
  await takeOut(root, s);
  expect(read(root, "app.txt")).toBe(list({ 2: "first, then mine" }));
  // The first one is under the person's own line now.
  await expect(takeOut(root, s)).rejects.toThrow(/You changed app\.txt since/);
  expect(read(root, "app.txt")).toBe(list({ 2: "first, then mine" }));
});

it("puts it in again after the person took it out with git, and after they committed it", async () => {
  const s = await createDesign(root, { name: "One" });
  await edit(s, { "app.txt": list({ 2: "design" }) });
  await putInApp(root, s);
  git("checkout", "-q", "--", "apps/web/app.txt");
  expect(await isInApp(root, s)).toBe(false);
  expect(await planPutIn(root, s)).toEqual({ files: [{ file: "app.txt", change: "changed" }] });
  await putInApp(root, s);
  git("commit", "-qam", "the design");
  expect((await planPutIn(root, s)).files).toEqual([]);
  // The design takes that commit, goes on, and only the rest is new.
  await updateDesign(s);
  await edit(s, { "app.txt": list({ 2: "design", 5: "more" }) });
  await putInApp(root, s);
  expect(read(root, "app.txt")).toBe(list({ 2: "design", 5: "more" }));
});

it("undoes what was run after it too, and leaves every file alone when one can't be written", async () => {
  const s = await createDesign(root, { name: "One" });
  await edit(s, { "app.txt": list({ 2: "design" }), "old/b.txt": "b\n", "package.json": '{"dependencies":{}}' });
  await putInApp(root, s, { then: { writes: ["lock.txt"], run: async () => write(root, "lock.txt", "locked\n") } });
  await takeOut(root, s);
  expect([existsSync(join(root, "lock.txt")), read(root, "package.json")]).toEqual([false, "{}"]);

  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const mode = statSync(join(root, "old")).mode;
  chmodSync(join(root, "old"), 0o500);
  try {
    await expect(putInApp(root, s)).rejects.toThrow(/isn't allowed to write/);
  } finally {
    chmodSync(join(root, "old"), mode);
  }
  expect(read(root, "app.txt")).toBe(list());
  expect((await planPutIn(root, s)).last).toBeUndefined();
});
