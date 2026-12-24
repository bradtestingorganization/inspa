// Putting a project on GitHub: real git, a bare repository for GitHub's, and a stand-in `gh`.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultRunner, type CommandRunner } from "../handoff.js";
import { createDesign, startedHere } from "./designs.js";
import { findSecrets, publishProject } from "./publish.js";

let dir: string;
let root: string;
let bare: string;
let gh: string[][];
/** What `gh repo create` and `git push` answer instead of working. */
let fail: { create?: string; push?: string; auth?: true };

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
/** What a failed try must leave as it was. */
const here = () => [git(root, "rev-parse", "HEAD"), git(root, "status", "--porcelain", "-uall"), git(root, "remote"), git(root, "ls-files", "-s")];
const bad = (stderr: string) => ({ code: 1, stdout: "", stderr });

const run: CommandRunner = async (cmd, args, opts) => {
  if (cmd === "git" && args[0] === "push") {
    if (fail.push) return bad(fail.push);
    return defaultRunner(
      "git",
      args.map((a) => (a.includes("github.com") ? bare : a)),
      opts,
    );
  }
  if (cmd !== "gh") return defaultRunner(cmd, args, opts);
  gh.push(args);
  if (args[0] === "auth" && fail.auth) return bad("You are not logged in");
  if (args[0] === "repo") {
    if (fail.create) return bad(fail.create);
    git(dir, "init", "-q", "--bare", "-b", "other", bare);
    const name = args[2]!;
    return { code: 0, stdout: `https://github.com/${name.includes("/") ? name : `ana/${name}`}\n`, stderr: "" };
  }
  return { code: 0, stdout: args[0] === "config" ? "https\n" : "", stderr: "" };
};
const publish = (o: Partial<Parameters<typeof publishProject>[1]> = {}) => publishProject(root, { name: "notes", private: true, run, ...o });

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-publish-test-"));
  root = path.join(dir, "notes");
  bare = path.join(dir, "bare.git");
  gh = [];
  fail = {};
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Ana");
  git(root, "config", "user.email", "ana@example.com");
  write(".gitignore", "node_modules\n.env.local\n.inspa\n");
  write("src/App.tsx", "export const App = () => null;\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Start Notes with Inspa");
});
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

describe("publishProject", () => {
  it("a project Inspa started: everything made so far is on GitHub, committed here too", async () => {
    write("src/Page.tsx", "export const Page = () => null;\n");
    write(".env.local", "KEY=1\n");
    expect(await publish()).toEqual({ url: "https://github.com/ana/notes" });
    expect(gh.find((a) => a[0] === "repo")).toEqual(["repo", "create", "notes", "--private"]);
    expect(git(bare, "ls-tree", "-r", "--name-only", "main").split("\n")).toEqual([".gitignore", "src/App.tsx", "src/Page.tsx"]);
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(git(root, "rev-parse", "HEAD")).toBe(git(bare, "rev-parse", "main"));
    expect(git(root, "rev-parse", "origin/main")).toBe(git(root, "rev-parse", "HEAD"));
    expect(git(root, "remote", "get-url", "origin")).toBe("https://github.com/ana/notes.git");
    expect(await startedHere(root)).toBe(false);
    // Asked again: it is there, and no second one is made.
    expect(await publish()).toEqual({ url: "https://github.com/ana/notes" });
    expect(gh.filter((a) => a[0] === "repo")).toHaveLength(1);
  });

  it("any other project: what the person did not commit stays here", async () => {
    git(root, "commit", "-q", "--amend", "-m", "init");
    write("src/mine.ts", "export {};\n");
    const before = git(root, "status", "--porcelain", "-uall");
    expect(await publish({ private: false, name: "acme/notes" })).toEqual({ url: "https://github.com/acme/notes" });
    expect(gh.find((a) => a[0] === "repo")).toEqual(["repo", "create", "acme/notes", "--public"]);
    expect(git(root, "status", "--porcelain", "-uall")).toBe(before);
    expect(git(bare, "ls-tree", "-r", "--name-only", "main")).not.toContain("mine.ts");
  });

  it("the base branch goes first, and the open design's own base too", async () => {
    git(root, "branch", "next");
    const design = await createDesign(root, { name: "Louder" });
    const pushed: string[] = [];
    const seen: CommandRunner = (cmd, args, opts) => {
      if (args[0] === "push") pushed.push(args[2]!.split(":")[1]!);
      return run(cmd, args, opts);
    };
    await publish({ branches: [design.design!.baseRef, "next", "gone"], run: seen });
    expect(pushed).toEqual(["refs/heads/main", "refs/heads/next"]);
  });

  it("nothing here changes when GitHub isn't connected, the name is taken or the push fails", async () => {
    write("src/Page.tsx", "export const Page = () => null;\n");
    const before = here();
    fail = { auth: true };
    expect(await publish()).toEqual({ needsGithub: "sign-in" });
    fail = { create: "GraphQL: Name already exists on this account (createRepository)" };
    expect(await publish()).toEqual({ problem: "name-taken" });
    fail = { push: "fatal: unable to access: Could not resolve host: github.com" };
    expect(await publish()).toEqual({ problem: "offline" });
    expect(here()).toEqual(before);
    // The repository was made: the next try fills it, unless who can see it was changed.
    gh = [];
    fail = { create: "Name already exists on this account" };
    expect(await publish({ private: false })).toEqual({ problem: "name-taken" });
    expect(await publish()).toEqual({ url: "https://github.com/ana/notes" });
    expect(gh.filter((a) => a[0] === "repo")).toHaveLength(1);
  });

  it("stops at files that hold a password or a key, until it is told to go on", async () => {
    const key = ["sk", "live", "abcdef0123456789"].join("_");
    write("src/pay.ts", `export const KEY = "${key}";\n`);
    write(".env", "TOKEN=1\n");
    const before = here();
    expect(await publish()).toEqual({ secrets: [".env", "src/pay.ts"] });
    expect(gh).toEqual([]);
    expect(here()).toEqual(before);
    expect(await publish({ anyway: true })).toEqual({ url: "https://github.com/ana/notes" });
  });
});

it("findSecrets also reads older versions, and leaves out examples and lockfiles", async () => {
  write("my files/service-account.json", "{}\n");
  write(".env.example", "KEY=\n");
  write("package-lock.json", `{"x":"https://user:${"p".repeat(8)}@example.com"}\n`);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "two");
  git(root, "rm", "-q", "my files/service-account.json");
  git(root, "commit", "-qm", "three");
  expect(await findSecrets(root, git(root, "rev-parse", "HEAD"))).toEqual(["my files/service-account.json"]);
});
