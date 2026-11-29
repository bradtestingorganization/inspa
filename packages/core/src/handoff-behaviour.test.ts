/**
 * Visual only (#239): `classifyBranch` reads what a hand-off branch changed from git and classifies it, for the MCP
 * `handoff` tool, whose PR body is the only place the "Behaviour change" flag can show (gate test 3).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_DIFF_FILE_BYTES } from "./edit/diff.js";
import { classifyBranch, defaultRunner, type CommandRunner } from "./handoff.js";

let root: string;
let base: string;

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (file: string, text: string | Buffer) => writeFileSync(path.join(root, file), text);

/** Commit the working tree on branch `change` and classify it against the first commit. */
async function classify(run: CommandRunner = defaultRunner) {
  git("switch", "--quiet", "-c", "change");
  git("add", "-A");
  git("commit", "--quiet", "--no-verify", "-m", "change");
  return classifyBranch({ root, branch: "change", baseRef: base, run });
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-classify-branch-"));
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  write("App.tsx", 'export const App = () => <h1 className="title">Hi</h1>;\n');
  write("Table.tsx", "export const Table = () => <table />;\n");
  write("package.json", JSON.stringify({ name: "app", dependencies: {} }, null, 2));
  git("add", ".");
  git("commit", "--quiet", "-m", "init");
  base = git("rev-parse", "HEAD");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("classifyBranch (#239)", () => {
  it("a className change, a new stylesheet and a new image are visual: no flag", async () => {
    write("App.tsx", 'export const App = () => <h1 className="title text-red-500">Hi</h1>;\n');
    write("app.css", ".title { color: red; }\n");
    write("logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(await classify()).toBeUndefined();
  });

  it("an added sort is behaviour, naming the file", async () => {
    write(
      "Table.tsx",
      [
        'import { sortBy } from "./sort";',
        "const invoices = [{ overdue: true }];",
        "export const Table = () => {",
        "  const rows = sortBy(invoices, (i) => !i.overdue);",
        "  return <table>{rows.length}</table>;",
        "};",
        "",
      ].join("\n"),
    );
    const flag = await classify();
    expect(flag?.reasons.length).toBeGreaterThan(0);
    expect(flag!.reasons.every((r) => r.startsWith("Table.tsx: "))).toBe(true);
    expect(flag!.reasons.join(" ")).toContain("sortBy");
  });

  it("a changed onClick handler is behaviour", async () => {
    write("App.tsx", 'export const App = () => <h1 className="title" onClick={() => alert(1)}>Hi</h1>;\n');
    expect((await classify())?.reasons.join(" ")).toContain("App.tsx: ");
  });

  it("a new dependency in package.json is behaviour", async () => {
    write("package.json", JSON.stringify({ name: "app", dependencies: { "left-pad": "1.3.0" } }, null, 2));
    expect((await classify())?.reasons.join(" ")).toMatch(/^package\.json: .*left-pad/);
  });

  it("a deleted component file is behaviour", async () => {
    unlinkSync(path.join(root, "Table.tsx"));
    expect((await classify())?.reasons.join(" ")).toMatch(/^Table\.tsx: /);
  });

  it("a code file too large to read is behaviour; a large image is still visual", async () => {
    const big = "x".repeat(MAX_DIFF_FILE_BYTES + 1);
    write("hero.png", Buffer.from(big));
    expect(await classify()).toBeUndefined();
    git("switch", "--quiet", "main");
    git("branch", "--quiet", "-D", "change");
    write("Big.tsx", `export const s = "${big}";\n`);
    expect((await classify())?.reasons.join(" ")).toMatch(/^Big\.tsx: .*too large/);
  });

  it("an unreadable file is judged by its path", async () => {
    write("Table.tsx", 'export const Table = () => <table className="t" />;\n');
    write("theme.css", ".t { color: red; }\n");
    const failShow: CommandRunner = async (cmd, args, opts) =>
      cmd === "git" && args[0] === "show" ? { code: 128, stdout: "", stderr: "fatal: bad object" } : defaultRunner(cmd, args, opts);
    const flag = await classify(failShow);
    expect(flag?.reasons.join(" ")).toMatch(/^Table\.tsx: .*too large/);
    expect(flag!.reasons.some((r) => r.startsWith("theme.css"))).toBe(false);
  });

  it("flags rather than passes a change it could not check, and never throws", async () => {
    write("App.tsx", 'export const App = () => <h1 className="title red">Hi</h1>;\n');
    const failDiff: CommandRunner = async (cmd, args, opts) =>
      cmd === "git" && args[0] === "diff" ? { code: 128, stdout: "", stderr: "fatal" } : defaultRunner(cmd, args, opts);
    expect((await classify(failDiff))?.reasons).toEqual([`could not check the change: git diff ${base} change failed`]);
  });
});
