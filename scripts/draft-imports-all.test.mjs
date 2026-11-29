// The draft import boundary on every project with an inspa/ folder (#515). See draft-imports-all.mjs. It runs drafts'
// built command (packages/core/dist), so `npm run build` comes first, as in CI's `check` job.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { findDraftRoots, main } from "./draft-imports-all.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO, "scripts", "draft-imports-all.mjs");
const OUTSIDE = "(draft-imports-outside: a draft imports only what the app could: its own files and declared packages)";
const APP = "(app-imports-draft: the app never imports a draft)";

const temps = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

/** A fixture tree (not a git checkout): `files` is `{ path: text }`. */
function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "draft-imports-all-"));
  temps.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

/** A project under `dir` with a declared package and one component. */
function project(dir) {
  return {
    [`${dir}/package.json`]: JSON.stringify({ name: "app", dependencies: { react: "^19.0.0" } }),
    [`${dir}/src/components/Button.tsx`]: "export function Button() { return null; }\n",
    [`${dir}/src/App.tsx`]: 'import { Button } from "./components/Button";\nexport const App = Button;\n',
  };
}

/** The script as CI runs it: a real process, so the exit code is the one the step sees. */
function run(root) {
  const r = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
  return { code: r.status, out: r.stdout.trim().split("\n"), err: r.stderr };
}

describe("draft imports on every project (#515)", () => {
  it("exits 1 with both directions' findings, file:line specifier (rule: why), the file relative to the repo", () => {
    const root = tree({
      ...project("examples/shop"),
      "examples/shop/inspa/drafts/welcome/A.tsx": 'import { useState } from "react";\nimport pad from "left-pad";\nexport default pad;\n',
      "examples/shop/src/pages/Home.tsx": 'import W from "../../inspa/drafts/welcome/A";\nexport default W;\n',
      ...project("e2e/fixtures/clean"),
      "e2e/fixtures/clean/inspa/drafts/hero/A.tsx": 'import { Button } from "../../../src/components/Button";\nexport default Button;\n',
    });
    const { code, out, err } = run(root);
    expect(err).toBe("");
    expect(code).toBe(1);
    expect(out).toEqual([
      `examples/shop/inspa/drafts/welcome/A.tsx:2 left-pad ${OUTSIDE}`,
      `examples/shop/src/pages/Home.tsx:1 ../../inspa/drafts/welcome/A ${APP}`,
      "draft imports: 2 roots with inspa/ checked: e2e/fixtures/clean, examples/shop; 2 findings",
    ]);
  });

  it("exits 0 on clean drafts and says how many roots it checked", () => {
    const root = tree({
      ...project("examples/shop"),
      "examples/shop/inspa/drafts/welcome/A.tsx":
        'import { useState } from "react";\nimport { Button } from "../../../src/components/Button";\nexport default Button;\n',
    });
    const { code, out } = run(root);
    expect(code).toBe(0);
    expect(out).toEqual(["draft imports: 1 root with inspa/ checked: examples/shop; 0 findings"]);
  });

  it("exits 0 on a tree with no inspa/ folder, and says so", () => {
    const root = tree(project("examples/shop"));
    const { code, out } = run(root);
    expect(code).toBe(0);
    expect(out).toEqual(["draft imports: 0 roots with inspa/ checked (none in this tree); 0 findings"]);
  });

  it("never enters node_modules, dist or other worktrees, and skips the ignore list", () => {
    const root = tree({
      "node_modules/pkg/inspa/x.ts": "",
      "examples/shop/dist/inspa/x.ts": "",
      ".claude/worktrees/other/examples/shop/inspa/x.ts": "",
      "e2e/fixtures/bad/inspa/drafts/a/A.tsx": "",
      "examples/shop/inspa/README.md": "",
    });
    expect(findDraftRoots(root)).toEqual(["e2e/fixtures/bad", "examples/shop"]);
    expect(findDraftRoots(root, ["e2e/fixtures/bad"])).toEqual(["examples/shop"]);
  });

  it("exits 2 and says to build when drafts' command is missing", () => {
    const err = [];
    expect(main([tree({})], { cli: join(tmpdir(), "no-such-draft-imports-cli.js"), log: () => {}, error: (l) => err.push(l) })).toBe(2);
    expect(err.join("\n")).toMatch(/run `npm run build` first/);
  });

  it("passes on this repo", () => {
    const out = [];
    const err = [];
    expect(main([REPO], { log: (l) => out.push(l), error: (l) => err.push(l) })).toBe(0);
    expect(err).toEqual([]);
    expect(out.at(-1)).toMatch(/^draft imports: \d+ roots? with inspa\/ checked.*; 0 findings$/);
  });
});
