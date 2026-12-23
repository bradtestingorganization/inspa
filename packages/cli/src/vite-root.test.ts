import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { sampleEnv } from "./data-env.js";
import { viteRootEnv } from "./vite-root.js";

const top = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa vite-root-")));
afterAll(() => rmSync(top, { recursive: true, force: true }));

it("a design's Vite may serve the packages of the project it was made from, and nothing else changes", () => {
  const app = path.join(top, "apps", "web");
  const worktree = path.join(app, ".inspa", "worktrees", "designs", "one");
  const design = path.join(worktree, "apps", "web");
  mkdirSync(path.join(top, ".git"), { recursive: true });
  mkdirSync(path.join(design, "node_modules"), { recursive: true });
  // A monorepo's own marker is in the worktree too, where the packages are not.
  writeFileSync(path.join(worktree, "pnpm-workspace.yaml"), "packages: []\n");
  writeFileSync(path.join(design, "package.json"), "{}");
  expect(viteRootEnv(app)).toEqual({});

  const vite = import.meta.resolve("vite");
  const script = `import fs, { existsSync } from "node:fs"; import { searchForWorkspaceRoot } from ${JSON.stringify(vite)};
    console.log(JSON.stringify([searchForWorkspaceRoot(process.cwd()), fs.existsSync("package.json"), existsSync(${JSON.stringify(path.join(top, "pnpm-workspace.yaml"))})]))`;
  const env = { ...process.env, ...viteRootEnv(design, {}) };
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: design, env, encoding: "utf8" });
  expect(JSON.parse(out)).toEqual([top, true, false]);
  expect(viteRootEnv(design, { NODE_OPTIONS: "--no-warnings" }).NODE_OPTIONS).toMatch(/^--no-warnings --require "/);
});

it("a design of a Next app gets one --require, which is all Next can hand on to its server", () => {
  const design = path.join(top, "site", ".inspa", "worktrees", "designs", "one");
  mkdirSync(path.join(design, "node_modules"), { recursive: true });
  writeFileSync(path.join(design, "package.json"), JSON.stringify({ dependencies: { next: "16.0.0" } }));
  const env = { ...viteRootEnv(design, {}), ...sampleEnv(design, viteRootEnv(design, {})) };
  expect(env.NODE_OPTIONS?.match(/--require/g)).toHaveLength(1);
});
