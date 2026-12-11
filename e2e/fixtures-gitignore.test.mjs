// e2e fixtures copied by makeDemoCopy (e2e/inspa-process.ts) become their own git repo. One with no .gitignore
// let the dev server's deps cache (node_modules/.vite/**) into an edit's changed files when vite wrote it during
// the turn (#1434, screen-edit flake). Every such fixture, a package.json and no lockfile of its own (the lockfile
// fixtures get node_modules/ excluded by scripts/compat/lib/prepare.mjs's gitBaseline), keeps node_modules out of
// git. Checked the way the specs use it: a git copy, then a vite cache write, then `git status`.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const copied = readdirSync(fixtures, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .filter(
    (name) =>
      existsSync(join(fixtures, name, "package.json")) &&
      !existsSync(join(fixtures, name, "package-lock.json")),
  );

/** git in `cwd`, with no global or system ignore rules, so only the fixture's own .gitignore counts. */
function git(cwd, ...args) {
  const r = spawnSync(
    "git",
    [
      "-c",
      "core.excludesFile=",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

describe("e2e fixtures copied into their own git repo", () => {
  it("finds the fixtures makeDemoCopy copies", () => {
    expect(copied).toContain("react-router-app");
    expect(copied).toContain("vite-noconfig-app");
  });

  for (const name of copied) {
    it(`${name}: the dev server's deps cache never shows as changed files`, () => {
      const dir = mkdtempSync(join(tmpdir(), `inspa-fixture-${name}-`));
      try {
        cpSync(join(fixtures, name), dir, {
          recursive: true,
          filter: (src) =>
            !["node_modules", "dist", ".inspa"].includes(basename(src)),
        });
        git(dir, "init", "-q", "-b", "main");
        git(dir, "add", "-A");
        git(dir, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
        mkdirSync(join(dir, "node_modules", ".vite", "deps"), {
          recursive: true,
        });
        writeFileSync(
          join(dir, "node_modules", ".vite", "deps", "_metadata.json"),
          "{}\n",
        );
        expect(git(dir, "status", "--porcelain", "--untracked-files=all")).toBe(
          "",
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
