import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { changedFiles, ROOT } from "./format-changed.mjs";

const SCRIPT = fileURLToPath(new URL("./format-changed.mjs", import.meta.url));

const FORMATTED_TS = "export const ok = { a: 1, b: 2 };\n";
const MESSY_TS = "export const   messy = {a:1,b:2}\n";

const repos = [];
afterEach(() => {
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function write(dir, file, text) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

/** A temp repo with this repo's biome.json: `main` holds `files`, and HEAD is a branch `pr` off it. */
function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "inspa-format-changed-"));
  repos.push(dir);
  git(dir, "init", "-q", "-b", "main");
  copyFileSync(join(ROOT, "biome.json"), join(dir, "biome.json"));
  for (const [file, text] of Object.entries(files)) write(dir, file, text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "checkout", "-q", "-b", "pr");
  return dir;
}

function commit(dir) {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");
}

function run(dir, ...args) {
  const r = spawnSync(process.execPath, [SCRIPT, "--base", "main", ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

describe("format-changed (#228, Biome format-on-touch)", () => {
  it("fails on a touched unformatted file and names only that file", () => {
    const dir = repo({ "src/a.ts": FORMATTED_TS, "src/untouched.ts": MESSY_TS });
    write(dir, "src/a.ts", `${FORMATTED_TS}export const   b = [1,2]\n`);
    commit(dir);
    const r = run(dir, "--check");
    expect(r.status).toBe(1);
    expect(r.err).toContain("src/a.ts");
    expect(r.err).not.toContain("untouched");
  });

  it("passes when the only unformatted file is one the branch doesn't touch", () => {
    const dir = repo({ "src/a.ts": FORMATTED_TS, "src/untouched.ts": MESSY_TS });
    write(dir, "src/a.ts", `${FORMATTED_TS}export const b = [1, 2];\n`);
    commit(dir);
    const r = run(dir, "--check");
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
  });

  it("ignores deleted files", () => {
    const dir = repo({ "src/gone.ts": MESSY_TS, "src/a.ts": FORMATTED_TS });
    unlinkSync(join(dir, "src/gone.ts"));
    commit(dir);
    expect(changedFiles({ cwd: dir, base: "main" }).files).toEqual([]);
    expect(run(dir, "--check").status).toBe(0);
  });

  it("ignores files that aren't JS, TS or JSON", () => {
    const dir = repo({ "notes.md": "# a\n", "styles.css": "a { color: red; }\n" });
    write(dir, "notes.md", "#   messy\n*  list\n");
    write(dir, "styles.css", "a{color:red}\n");
    write(dir, "ci.yml", "a:   [1,2]\n");
    commit(dir);
    expect(changedFiles({ cwd: dir, base: "main" }).files).toEqual([]);
    expect(run(dir, "--check").status).toBe(0);
  });

  it("checks JSON and module variants, and skips what biome.json leaves out (fixtures, snapshots)", () => {
    const dir = repo({});
    write(dir, "config.json", '{"a":1,\n"b":[1,2]}\n');
    write(dir, "tool.mjs", "export default function(){return 1}\n");
    write(dir, "test/fixtures/sample.tsx", "export const   X = () => <div   />\n");
    write(dir, "src/__snapshots__/a.test.ts.snap", "exports[`a`] = `1`\n");
    commit(dir);
    expect(changedFiles({ cwd: dir, base: "main" }).files).toEqual(["config.json", "test/fixtures/sample.tsx", "tool.mjs"]);
    const r = run(dir, "--check");
    expect(r.status).toBe(1);
    expect(r.err).toContain("config.json");
    expect(r.err).toContain("tool.mjs");
    expect(r.err).not.toContain("fixtures");
  });

  it("counts uncommitted edits and untracked files, not only commits", () => {
    const dir = repo({ "src/a.ts": FORMATTED_TS });
    write(dir, "src/a.ts", MESSY_TS);
    write(dir, "src/new.ts", MESSY_TS);
    expect(changedFiles({ cwd: dir, base: "main" }).files).toEqual(["src/a.ts", "src/new.ts"]);
    const r = run(dir, "--check");
    expect(r.status).toBe(1);
    expect(r.err).toContain("src/a.ts");
    expect(r.err).toContain("src/new.ts");
  });

  it("compares with the merge base, so files changed on main since the branch point don't count", () => {
    const dir = repo({ "src/a.ts": FORMATTED_TS });
    git(dir, "checkout", "-q", "main");
    write(dir, "src/main-only.ts", MESSY_TS);
    commit(dir);
    git(dir, "checkout", "-q", "pr");
    write(dir, "src/a.ts", `${FORMATTED_TS}export const b = 2;\n`);
    commit(dir);
    expect(changedFiles({ cwd: dir, base: "main" }).files).toEqual(["src/a.ts"]);
  });

  it("formats the touched files in place, and leaves untouched ones alone", () => {
    const dir = repo({ "src/a.ts": FORMATTED_TS, "src/untouched.ts": MESSY_TS });
    write(dir, "src/a.ts", MESSY_TS);
    const r = run(dir);
    expect(r.status).toBe(0);
    expect(r.out).toContain("1 reformatted");
    expect(readFileSync(join(dir, "src/a.ts"), "utf8")).toBe("export const messy = { a: 1, b: 2 };\n");
    expect(readFileSync(join(dir, "src/untouched.ts"), "utf8")).toBe(MESSY_TS);
    expect(run(dir, "--check").status).toBe(0);
  });

  it("fails, rather than passing on no files, when the base isn't there", () => {
    const dir = repo({ "src/a.ts": FORMATTED_TS });
    const r = spawnSync(process.execPath, [SCRIPT, "--check", "--base", "origin/main"], { cwd: dir, encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("origin/main");
  });
});
