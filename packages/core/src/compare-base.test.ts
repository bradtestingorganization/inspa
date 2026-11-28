import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import type { DevServerStarter } from "./devserver.js";
import { baseRefCandidates, CompareBaseError, createCompareBase, resolveBaseRef, stopAllCompareBases } from "./compare-base.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/** Mock dev server: records starts/stops, never spawns anything. */
function mockStarter(fail?: string) {
  const started: { cwd: string; port: number }[] = [];
  const stopped: number[] = [];
  const start: DevServerStarter = async ({ cwd, port }) => {
    started.push({ cwd, port });
    if (fail) throw new Error(fail);
    return { url: `http://localhost:${port}/`, stop: async () => void stopped.push(port) };
  };
  return { start, started, stopped };
}

let dir: string;
let repo: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-compare-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
});

afterEach(async () => {
  await stopAllCompareBases();
  await rm(dir, { recursive: true, force: true });
});

/** The fake agent's edit in the working tree: the session's change, not on `main`. */
async function editWithFakeAgent(): Promise<void> {
  await new FakeAgent().run(
    { prompt: "Make the summary stand out", context: { target: { file: "src/App.tsx", line: 7, component: "App" } } },
    { cwd: repo },
  );
}

const branches = () => git(repo, "branch", "--format=%(refname:short)").split("\n").filter(Boolean);
const worktrees = () => git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree "));

describe("createCompareBase (#303)", () => {
  it("starts main in a detached worktree that doesn't have the session's edits", async () => {
    const before = await readFile(path.join(repo, "src/App.tsx"), "utf8");
    await editWithFakeAgent();
    const edited = await readFile(path.join(repo, "src/App.tsx"), "utf8");
    expect(edited).not.toBe(before);

    const dev = mockStarter();
    const base = createCompareBase({ root: repo, startDevServer: dev.start });
    expect(base.current()).toBeUndefined();
    const info = await base.start();

    expect(info.ref).toBe("main");
    expect(info.resolvedRef).toBe("main");
    expect(info.commit).toBe(git(repo, "rev-parse", "main"));
    expect(info.worktree).toBe(path.join(repo, ".inspa", "worktrees", "compare-base"));
    expect(dev.started).toEqual([{ cwd: info.appDir, port: expect.any(Number) }]);
    expect(info.url).toBe(`http://localhost:${dev.started[0]!.port}/`);
    expect(await readFile(path.join(info.appDir, "src/App.tsx"), "utf8")).toBe(before);
    expect(base.current()).toEqual(info);
    // No branch is created, and the main checkout still has the edit and stays where it was.
    expect(branches()).toEqual(["main"]);
    expect(await readFile(path.join(repo, "src/App.tsx"), "utf8")).toBe(edited);
    // Dev-server output (#288) is ignored in the worktree.
    const exclude = await readFile(path.join(repo, ".git", "info", "exclude"), "utf8");
    expect(exclude).toContain("node_modules/");
    expect(exclude).toContain(".vite/");
  });

  it("reuses the running base, and restarts when main moved", async () => {
    const dev = mockStarter();
    const base = createCompareBase({ root: repo, startDevServer: dev.start });
    const [a, b] = await Promise.all([base.start(), base.start()]);
    expect(b).toEqual(a);
    expect(await base.start()).toEqual(a);
    expect(dev.started).toHaveLength(1);

    await writeFile(path.join(repo, "src/App.tsx"), "export const moved = 1;\n");
    git(repo, "commit", "-q", "-am", "main moved");
    const c = await base.start();
    expect(c.commit).toBe(git(repo, "rev-parse", "main"));
    expect(c.commit).not.toBe(a.commit);
    expect(dev.started).toHaveLength(2);
    expect(dev.stopped).toEqual([dev.started[0]!.port]);
    expect(await readFile(path.join(c.appDir, "src/App.tsx"), "utf8")).toBe("export const moved = 1;\n");
  });

  it("cleans up: stop() kills the server and removes the worktree, and is safe twice", async () => {
    const dev = mockStarter();
    const base = createCompareBase({ root: repo, startDevServer: dev.start });
    const info = await base.start();
    expect(existsSync(info.worktree)).toBe(true);
    expect(worktrees()).toHaveLength(2);

    await base.stop();
    await base.stop();
    expect(dev.stopped).toEqual([dev.started[0]!.port]);
    expect(existsSync(info.worktree)).toBe(false);
    expect(worktrees()).toHaveLength(1);
    expect(base.current()).toBeUndefined();
    expect(branches()).toEqual(["main"]);

    // It can start again after a stop.
    await base.start();
    expect(dev.started).toHaveLength(2);
  });

  it("stopAllCompareBases stops every live base (CLI exit)", async () => {
    const dev = mockStarter();
    const base = createCompareBase({ root: repo, startDevServer: dev.start });
    const info = await base.start();
    await stopAllCompareBases();
    expect(dev.stopped).toHaveLength(1);
    expect(existsSync(info.worktree)).toBe(false);
  });

  it("replaces a worktree left over from a run that didn't exit cleanly", async () => {
    const dev = mockStarter();
    const first = createCompareBase({ root: repo, startDevServer: dev.start });
    const info = await first.start();
    // A crashed run: the worktree is still there, nothing knows about it.
    const second = createCompareBase({ root: repo, startDevServer: dev.start });
    const again = await second.start();
    expect(again.worktree).toBe(info.worktree);
    expect(existsSync(path.join(again.appDir, "src/App.tsx"))).toBe(true);
    expect(worktrees()).toHaveLength(2);
  });

  it("fails clearly when the dev server doesn't start, and leaves nothing behind", async () => {
    const dev = mockStarter("`npm run dev` exited (code 1) before serving http://localhost:1234/");
    const base = createCompareBase({ root: repo, startDevServer: dev.start });
    const err = await base.start().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CompareBaseError);
    expect((err as Error).message).toMatch(/The dev server for main didn't start: `npm run dev` exited \(code 1\)/);
    expect(existsSync(path.join(repo, ".inspa", "worktrees", "compare-base"))).toBe(false);
    expect(worktrees()).toHaveLength(1);
    expect(base.current()).toBeUndefined();
  });

  it("fails clearly when there is no base branch", async () => {
    git(repo, "branch", "-m", "main", "feature");
    const dev = mockStarter();
    await expect(createCompareBase({ root: repo, startDevServer: dev.start }).start()).rejects.toThrow(
      'No branch "main" to compare with (tried main, origin/main, master, origin/master).',
    );
    await expect(createCompareBase({ root: repo, ref: "develop", startDevServer: dev.start }).start()).rejects.toThrow(
      'No branch "develop" to compare with (tried develop, origin/develop).',
    );
    expect(dev.started).toEqual([]);
  });

  it("fails clearly outside a git repository", async () => {
    const plain = path.join(dir, "plain");
    await cp(FIXTURE, plain, { recursive: true });
    await expect(createCompareBase({ root: plain, startDevServer: mockStarter().start }).start()).rejects.toThrow(
      /is not inside a git repository/,
    );
  });

  it("uses a configured base branch, and runs the app from its subfolder in a monorepo", async () => {
    // The app lives in apps/web of the repo; compare with `release`.
    const mono = path.join(dir, "mono");
    await cp(FIXTURE, path.join(mono, "apps", "web"), { recursive: true });
    git(mono, "init", "-q", "-b", "main");
    git(mono, "-c", "user.email=t@e.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", "add", "-A");
    git(mono, "-c", "user.email=t@e.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init");
    git(mono, "branch", "release");
    const app = path.join(mono, "apps", "web");
    const dev = mockStarter();
    const info = await createCompareBase({ root: app, ref: "release", startDevServer: dev.start }).start();
    expect(info.ref).toBe("release");
    expect(info.worktree).toBe(path.join(app, ".inspa", "worktrees", "compare-base"));
    expect(info.appDir).toBe(path.join(info.worktree, "apps", "web"));
    expect(dev.started[0]!.cwd).toBe(info.appDir);
  });

  it("a stop while starting wins: the late server is stopped too", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const stopped: number[] = [];
    const start: DevServerStarter = async ({ port }) => {
      await gate;
      return { url: `http://localhost:${port}/`, stop: async () => void stopped.push(port) };
    };
    const base = createCompareBase({ root: repo, startDevServer: start });
    const starting = base.start();
    const stopping = base.stop();
    release();
    await expect(starting).rejects.toThrow(/turned off while it was starting/);
    await stopping;
    expect(stopped).toHaveLength(1);
    expect(existsSync(path.join(repo, ".inspa", "worktrees", "compare-base"))).toBe(false);
    expect(base.current()).toBeUndefined();
  });
});

describe("baseRefCandidates / resolveBaseRef", () => {
  it("tries the local branch, then the remote one; the default main falls back to master", () => {
    expect(baseRefCandidates("main", false)).toEqual(["main", "origin/main", "master", "origin/master"]);
    expect(baseRefCandidates("develop", true)).toEqual(["develop", "origin/develop"]);
    expect(baseRefCandidates("upstream/main", true)).toEqual(["upstream/main"]);
  });

  it("uses \"baseBranch\" from inspa.config.json when no ref is given", async () => {
    git(repo, "branch", "release");
    await writeFile(path.join(repo, "inspa.config.json"), JSON.stringify({ baseBranch: "release" }));
    const info = await createCompareBase({ root: repo, startDevServer: mockStarter().start }).start();
    expect(info.ref).toBe("release");
    expect(info.resolvedRef).toBe("release");
  });

  it("resolves master when there is no main", async () => {
    git(repo, "branch", "-m", "main", "master");
    expect(await resolveBaseRef(repo)).toEqual({ resolvedRef: "master", commit: git(repo, "rev-parse", "master") });
  });
});
