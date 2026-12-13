import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diffSnapshots, isGeneratedOutput, snapshotTree } from "./git.js";

// #1455: a project with no .gitignore. Vite's dep optimizer writes node_modules/.vite/** during a turn; none of it
// is an edit's file.
let repo: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString();
const write = async (rel: string, text: string) => {
  await mkdir(dirname(join(repo, rel)), { recursive: true });
  await writeFile(join(repo, rel), text);
};

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "inspa-git-test-"));
  await write("app/src/App.tsx", "export const App = () => null;\n");
  await write("app/node_modules/react/index.js", "module.exports = {};\n");
  git("init", "-q");
  git("add", "app/src");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

async function writeTurn(): Promise<void> {
  await write("app/src/App.tsx", "export const App = () => <main />;\n");
  await write("app/src/New.tsx", "export const New = 1;\n");
  await write("app/node_modules/.vite/deps/x.js", "export default 1;\n");
  await write("app/node_modules/.vite/deps_temp_abc123/y.js", "export default 2;\n");
  await write("app/packages/ui/node_modules/z/index.js", "module.exports = 3;\n");
}

describe("snapshotTree skips node_modules (#1455)", () => {
  it("reports only source files from the repo top, with no .gitignore", async () => {
    const before = await snapshotTree(repo);
    expect([...before.keys()].some((p) => p.includes("node_modules"))).toBe(false);
    await writeTurn();
    const after = await snapshotTree(repo);
    expect([...after.keys()].sort()).toEqual(["app/src/App.tsx", "app/src/New.tsx"]);
    expect(diffSnapshots(before, after)).toEqual(["app/src/App.tsx", "app/src/New.tsx"]);
  });

  it("reports only source files from a root inside the repo", async () => {
    const root = join(repo, "app");
    const before = await snapshotTree(root);
    await writeTurn();
    expect(diffSnapshots(before, await snapshotTree(root))).toEqual(["src/App.tsx", "src/New.tsx"]);
  });

  it("skips a tracked node_modules file and a symlinked node_modules", async () => {
    git("add", "-f", "app/node_modules/react/index.js");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "vendored");
    const target = await mkdtemp(join(tmpdir(), "inspa-git-test-store-"));
    try {
      await mkdir(join(repo, "linked"), { recursive: true });
      await symlink(target, join(repo, "linked/node_modules"), "junction");
      const before = await snapshotTree(repo);
      expect([...before.keys()]).toEqual([]); // not `linked/node_modules`, git's one bare entry for the symlink
      await write("app/node_modules/react/index.js", "module.exports = { changed: true };\n");
      await write("app/src/App.tsx", "export const App = () => <p />;\n");
      expect(diffSnapshots(before, await snapshotTree(repo))).toEqual(["app/src/App.tsx"]);
    } finally {
      await rm(target, { recursive: true, force: true });
    }
  });
});

// #1715: Next 16 appends to `.next/dev/logs/next-development.log` while the dev server runs. In a project with no
// .gitignore every run "changed" it, and a held run could never be allowed (it moved again before Allow).
describe("snapshotTree skips dev-server and build output (#1715)", () => {
  async function devServerWrites(n: number): Promise<void> {
    await write("app/.next/dev/logs/next-development.log", `line ${n}\n`);
    await write("app/.next/cache/webpack/x.pack", `pack ${n}`);
    await write("app/dist/assets/index.js", `bundle ${n}`);
    await write("app/.vite/deps/react.js", `dep ${n}`);
    await write("app/.turbo/cache/a.log", `turbo ${n}`);
    await write("apps/web/.next/server/page.js", `page ${n}`);
  }

  it("leaves out .next, dist, .vite and .turbo at any depth, with no .gitignore", async () => {
    await devServerWrites(1);
    const before = await snapshotTree(repo);
    expect([...before.keys()]).toEqual([]);
    await devServerWrites(2);
    await write("app/src/App.tsx", "export const App = () => <h1 />;\n");
    expect(diffSnapshots(before, await snapshotTree(repo))).toEqual(["app/src/App.tsx"]);
    expect(diffSnapshots(before, await snapshotTree(join(repo, "app")))).toEqual(["src/App.tsx"]);
  });

  it("isGeneratedOutput matches whole path segments only", () => {
    for (const p of [".next/dev/logs/next-development.log", "dist/index.js", "apps/web/.next/x", "node_modules", ".vite/deps/a.js", "a/.svelte-kit/b"]) {
      expect(isGeneratedOutput(p)).toBe(true);
    }
    for (const p of ["src/dist.ts", "src/distance/a.ts", "next.config.js", "src/.nextrc", "inspa/drafts/a.tsx"]) {
      expect(isGeneratedOutput(p)).toBe(false);
    }
  });
});
