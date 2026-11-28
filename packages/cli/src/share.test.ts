import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkpoint, createSession } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "./index.js";
import { parseShareArgs, SHARE_HELP } from "./share.js";

let root: string;

async function capture(argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, root);
  return { code, out, err };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-share-cli-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  writeFileSync(join(root, ".gitignore"), ".inspa/\n");
  writeFileSync(join(root, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("inspa share (#575)", () => {
  it("parses --session / --out", () => {
    expect(parseShareArgs([])).toEqual({ help: false });
    expect(parseShareArgs(["--dry-run"])).toEqual({ help: false, dryRun: true });
    expect(() => parseShareArgs(["--dry-run=yes"])).toThrow(/takes no value/);
    expect(parseShareArgs(["--session", "abc", "--out=r.html"])).toEqual({ help: false, session: "abc", out: "r.html" });
    expect(() => parseShareArgs(["--out"])).toThrow(/needs a value/);
    expect(() => parseShareArgs(["x"])).toThrow(/Unexpected argument/);
  });

  it("prints help", async () => {
    expect(await capture(["share", "--help"])).toEqual({ code: 0, out: SHARE_HELP, err: "" });
  });

  it("says clearly when there is no session", async () => {
    const r = await capture(["share"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("No design session");
  });

  it("writes the review file for the current session and explains missing screenshots", async () => {
    const s = await createSession(root, { name: "Polish" });
    writeFileSync(join(root, "a.txt"), "b\n");
    await checkpoint(s, { kind: "prompt", prompt: "Make it bolder" });
    const r = await capture(["share", "--out", "review.html"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Wrote ${join(root, "review.html")}`);
    expect(r.out).toContain("1 step, 0 screenshots, 0 notes");
    expect(r.out).toContain("no screenshots");
    const html = readFileSync(join(root, "review.html"), "utf8");
    expect(html).toContain("Make it bolder");
    expect(html).toContain("This session has no screenshots");
  });
});
