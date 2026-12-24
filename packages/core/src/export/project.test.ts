// What leaves the computer, on a real git repo: the app at its top, or a package of a workspace.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDesign } from "../session/designs.js";
import { checkpoint, createSession, undo } from "../session/session.js";
import { exportFolder, exportInfo, exportPatch, exportZip, mayExport } from "./project.js";
import { filesUnder } from "./zip.js";

let dir: string;
let app: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
const write = (root: string, files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
};
const commit = (root: string) => {
  git(root, "add", "-A");
  git(root, "commit", "-qm", "start");
};
const NEXT = "<!-- BEGIN:nextjs-agent-rules -->\nrules\n<!-- END:nextjs-agent-rules -->\n";
const SOURCE = {
  "package.json": '{"scripts":{"build":"x"}}',
  "src/App.tsx": "one\n",
  "src/[id].tsx": "id\n",
  ".env.example": "KEY=\n",
  ".gitignore": "node_modules\n.inspa\n",
};
const LEFT_OUT = {
  ".env": "A=1",
  ".env.local": "A=1",
  "server.pem": "x",
  "service-account.json": "{}",
  ".inspa/settings.json": "{}",
  "inspa/README.md": "# inspa",
  "inspa/drafts/refund/A.tsx": "draft",
  "inspa/fixtures/sample.json": "{}",
  "node_modules/a/index.js": "x",
  ".next/x.js": "x",
  "dist/x.js": "x",
  "build/x.js": "x",
  "AGENTS.md": NEXT,
  "CLAUDE.md": "@AGENTS.md\n",
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa export-"));
  app = join(dir, "My shop");
  write(app, SOURCE);
  git(app, "init", "-q", "-b", "main");
  git(app, "config", "core.autocrlf", "false");
  // Neither may change what a patch looks like.
  git(app, "config", "diff.noprefix", "true");
  git(app, "config", "color.ui", "always");
  commit(app);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function design(root = app) {
  const s = await createDesign(root, { name: "Calmer header" });
  const step = (files: Record<string, string>) => {
    write(s.root, files);
    return checkpoint(s, { kind: "text", summary: "edit", src: "src/App.tsx:1", route: "/" });
  };
  return { s, step };
}

/** The files in a zip, by name. */
function unzip(zip: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  const end = zip.lastIndexOf("PK\x05\x06", undefined, "latin1");
  let at = zip.readUInt32LE(end + 16);
  for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const from = local + 30 + zip.readUInt16LE(local + 26);
    const body = zip.subarray(from, from + zip.readUInt32LE(at + 20));
    out[zip.toString("utf8", at + 46, at + 46 + nameLength)] = (zip.readUInt16LE(at + 10) ? inflateRawSync(body) : body).toString("utf8");
    at += 46 + nameLength;
  }
  return out;
}

it("a design's zip has its current step, without undone changes, secrets, prototypes or built files", async () => {
  const { s, step } = await design();
  await step({ "src/App.tsx": "two\n", "src/New.tsx": "new\n", ...LEFT_OUT });
  await step({ "src/App.tsx": "undone\n" });
  await undo(s);
  const files = await exportZip(s.root, async (file, name) => {
    expect(name).toBe("My-shop-calmer-header.zip");
    await copyFile(file, join(dir, name));
    return unzip(readFileSync(file));
  });
  const top = "My-shop-calmer-header/";
  expect(Object.keys(files).sort()).toEqual([".env.example", ".gitignore", "package.json", "src/App.tsx", "src/New.tsx", "src/[id].tsx"].map((f) => top + f));
  expect(files[`${top}src/App.tsx`]).toBe("two\n");
});

it("the original app is saved as it is, new files too, and nothing is written over", async () => {
  write(app, { ...LEFT_OUT, "src/App.tsx": "mine\n", "src/new.ts": "x" });
  const into = join(dir, "out");
  const first = await exportFolder(app, into);
  expect(await filesUnder(first)).toEqual([".env.example", ".gitignore", "package.json", "src/App.tsx", "src/[id].tsx", "src/new.ts"]);
  expect(readFileSync(join(first, "src/App.tsx"), "utf8")).toBe("mine\n");
  expect(await exportFolder(app, into)).toBe(`${first}-2`);
  await expect(exportFolder(app, join(app, "copy"))).rejects.toThrow("inside this project");
  expect(existsSync(join(app, "copy"))).toBe(false);
});

it("a project that isn't in git is saved too, by its own ignore rules", async () => {
  const plain = join(dir, "site");
  write(plain, { "index.html": "<p>", "dist/site.css": "p{}", ".gitignore": "secret.txt\n", "secret.txt": "x", ".env": "A=1", "node_modules/a.js": "x" });
  expect(await filesUnder(await exportFolder(plain, dir))).toEqual([".gitignore", "dist/site.css", "index.html"]);
  await expect(exportPatch(plain)).rejects.toThrow("no changes");
});

it("a patch applies to the branch the design started from", async () => {
  const { s, step } = await design();
  await expect(exportPatch(s.root)).rejects.toThrow("no changes");
  await step({ "src/[id].tsx": "changed\n", "src/New.tsx": "new\n", ...LEFT_OUT });
  await step({ "src/App.tsx": "undone\n" });
  await undo(s);
  const { name, patch } = await exportPatch(s.root);
  expect(name).toBe("My-shop-calmer-header.patch");
  expect(await exportInfo(s.root)).toEqual({ name: "My-shop-calmer-header", changed: 2 });
  writeFileSync(join(dir, name), patch);
  git(app, "apply", join(dir, name));
  expect(git(app, "status", "--porcelain", "-uall").trim().split("\n").sort()).toEqual(["?? src/New.tsx", "M src/[id].tsx"]);
});

it("a project Inspa started has its own changes in the patch, without undone ones", async () => {
  git(app, "commit", "-q", "--amend", "-m", "Start My shop with Inspa");
  git(app, "tag", "start");
  const s = await createSession(app, { name: "Design session" });
  await expect(exportPatch(app)).rejects.toThrow("no changes");
  const step = (files: Record<string, string>) => {
    write(app, files);
    return checkpoint(s, { kind: "text", summary: "edit", src: "src/App.tsx:1", route: "/" });
  };
  await step({ "src/App.tsx": "two\n", "src/New.tsx": "new\n", ...LEFT_OUT });
  await step({ "src/App.tsx": "undone\n" });
  await undo(s);
  const { name, patch } = await exportPatch(app);
  expect(name).toBe("My-shop.patch");
  expect(await exportInfo(app)).toEqual({ name: "My-shop", changed: 2 });
  const copy = join(dir, "copy");
  git(dir, "clone", "-q", "-b", "start", app, copy);
  writeFileSync(join(dir, name), patch);
  git(copy, "apply", join(dir, name));
  expect(readFileSync(join(copy, "src/App.tsx"), "utf8")).toBe("two\n");
  expect(git(copy, "status", "--porcelain", "-uall").trim().split("\n").sort()).toEqual(["?? src/New.tsx", "M src/App.tsx"]);
  // Making a design from the project commits its work first. It is still what was made here.
  await createDesign(app, { name: "Try dark" });
  await createSession(app, { name: "Design session" });
  const files = (await exportPatch(app)).patch.toString().match(/(?<=^\+\+\+ b\/).+$/gm);
  expect(files).toEqual(["AGENTS.md", "CLAUDE.md", "src/App.tsx", "src/New.tsx"]);
  // Any other app stays read-only: its folder has no changes of its own to send.
  git(app, "remote", "add", "origin", copy);
  await expect(exportPatch(app)).rejects.toThrow("no changes");
});

it("an app in a workspace is saved with the packages it needs", async () => {
  const top = join(dir, "mono");
  write(top, { "package.json": "{}", "pnpm-lock.yaml": "", "packages/ui/a.ts": "a", "apps/web/package.json": "{}", "apps/web/src/App.tsx": "one\n" });
  git(top, "init", "-q", "-b", "main");
  commit(top);
  const { s, step } = await design(join(top, "apps/web"));
  await step({ "src/App.tsx": "two\n", "inspa/README.md": "# inspa" });
  expect(await filesUnder(await exportFolder(s.root, join(dir, "out")))).toEqual([
    "apps/web/package.json",
    "apps/web/src/App.tsx",
    "package.json",
    "packages/ui/a.ts",
    "pnpm-lock.yaml",
  ]);
});

it("package settings go along only without a sign-in", async () => {
  write(app, { ".npmrc": "node-linker=hoisted\n//r.example/:_authToken=${TOKEN}\n", "pkg/.npmrc": `//r.example/:_auth${"Token"}=abc\n` });
  expect(await filesUnder(await exportFolder(app, join(dir, "out")))).toEqual(expect.arrayContaining([".npmrc"]));
  expect(await filesUnder(await exportFolder(app, join(dir, "out")))).not.toContain("pkg/.npmrc");
});

it("a committed dist stays, a committed secret does not", () => {
  expect(mayExport("dist/site.css", "", true)).toBe(true);
  expect(mayExport("dist/site.css", "", false)).toBe(false);
  for (const f of [".env", "config/prod.env", "id_rsa", "a/server.key", ".git/config"]) expect(mayExport(f, "", true), f).toBe(false);
  expect(mayExport("apps/web/inspa/README.md", "apps/web/", true)).toBe(false);
  expect(mayExport("src/inspa/a.ts", "", true)).toBe(true);
});
