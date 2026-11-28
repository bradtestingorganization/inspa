// Retry / More like this on the variant board (#444): with the fake agent and a mock dev server.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import type { AgentAdapter, EditTask } from "./agent/types.js";
import type { DevServerStarter } from "./devserver.js";
import { describeDirection } from "./plan.js";
import { cleanupVariants, createVariants, liveVariantIds, moreLikeVariant, regenerateVariant, variantPatch } from "./variants.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

const task: EditTask = {
  prompt: "Make the summary stand out",
  context: { target: { file: "src/App.tsx", line: 7, component: "App" } },
};

function mockStarter() {
  const stopped: number[] = [];
  const start: DevServerStarter = async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => void stopped.push(port) });
  return { start, stopped };
}

function branches(repo: string): string[] {
  return git(repo, "branch", "--format=%(refname:short)").split("\n").filter((b) => b.startsWith("inspa/")).sort();
}

function worktrees(repo: string): string[] {
  return git(repo, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length))
    .filter((w) => w.includes(".inspa"));
}

let dir: string;
let repo: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-regen-"));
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
  await rm(dir, { recursive: true, force: true });
});

async function threeOptions(start: DevServerStarter, agent: AgentAdapter = new FakeAgent()) {
  return createVariants({ root: repo, n: 3, slug: "stand out", task, agent, startDevServer: start });
}

describe("regenerateVariant (Retry, #444)", () => {
  it("replaces only that option's branch, worktree and server; the others are untouched", async () => {
    const dev = mockStarter();
    const set = await threeOptions(dev.start);
    const [a, b, c] = set;
    const aFile = await readFile(path.join(a!.worktree, "src/App.tsx"), "utf8");
    const bFile = await readFile(path.join(b!.worktree, "src/App.tsx"), "utf8");
    const bPort = Number(new URL(b!.url).port);

    const r = await regenerateVariant({ root: repo, variants: set, id: b!.id, task, agent: new FakeAgent(), startDevServer: dev.start });

    expect(r.variants.map((v) => v.letter)).toEqual(["a", "b", "c"]);
    const nb = r.variants[1]!;
    expect(r.replaced).toEqual({ [b!.id]: nb.id });
    expect(nb.id).toBe("stand-out-retry-b");
    expect(nb.branch).toBe("inspa/stand-out-retry-b");
    expect(nb.attempt).toBe(2);
    expect(nb.summary).toContain("(attempt 2)");
    expect(nb.baseCommit).toBe(b!.baseCommit);
    const nbFile = await readFile(path.join(nb.worktree, "src/App.tsx"), "utf8");
    expect(nbFile).toContain('data-inspa-edit="b"');
    expect(nbFile).toContain("--inspa-fake-b-2");
    expect(nbFile).not.toBe(bFile);
    // A and C are the same objects, files and servers.
    expect(r.variants[0]).toBe(a);
    expect(r.variants[2]).toBe(c);
    expect(await readFile(path.join(a!.worktree, "src/App.tsx"), "utf8")).toBe(aFile);
    // The old B is gone: server stopped, worktree and branch removed.
    expect(dev.stopped).toEqual([bPort]);
    expect(existsSync(b!.worktree)).toBe(false);
    expect(branches(repo)).toEqual(["inspa/stand-out-a", "inspa/stand-out-c", "inspa/stand-out-retry-b"]);
    expect(liveVariantIds()).toEqual(expect.arrayContaining([a!.id, nb.id, c!.id]));
    expect(liveVariantIds()).not.toContain(b!.id);

    // Retrying again counts up and reuses no taken branch.
    const r2 = await regenerateVariant({ root: repo, variants: r.variants, id: nb.id, task, agent: new FakeAgent(), startDevServer: dev.start });
    expect(r2.variants[1]!.attempt).toBe(3);
    expect(branches(repo)).toHaveLength(3);
    // The retried option's patch is a normal option patch from the original base.
    expect((await variantPatch(repo, r2.variants[1]!)).toString()).toContain('data-inspa-edit="b"');

    await cleanupVariants({ root: repo, variants: r2.variants });
    expect(worktrees(repo)).toEqual([]);
    expect(branches(repo)).toEqual([]);
  });

  it("keeps the old option live when the retry fails", async () => {
    const dev = mockStarter();
    const set = await threeOptions(dev.start);
    const failing: AgentAdapter = { name: "boom", run: async () => Promise.reject(new Error("agent exploded")) };
    await expect(
      regenerateVariant({ root: repo, variants: set, id: set[0]!.id, task, agent: failing, startDevServer: dev.start }),
    ).rejects.toThrow(/Retry of option A failed: .*agent exploded/);
    expect(existsSync(set[0]!.worktree)).toBe(true);
    expect(branches(repo)).toEqual(["inspa/stand-out-a", "inspa/stand-out-b", "inspa/stand-out-c"]);
    expect(dev.stopped).toEqual([]);
    await cleanupVariants({ root: repo, variants: set });
  });
});

describe("moreLikeVariant (More like this, #444)", () => {
  it("keeps the base option and replaces the others with variations that start from its code", async () => {
    const dev = mockStarter();
    const set = await threeOptions(dev.start);
    const [a, b, c] = set;
    const seen: EditTask[] = [];
    const fake = new FakeAgent();
    const agent: AgentAdapter = {
      name: "spy",
      run: async (t, o) => {
        seen.push(t);
        // The base option's change is already in the worktree when the agent starts.
        expect(await readFile(path.join(o.cwd, "src/App.tsx"), "utf8")).toContain('data-inspa-edit="b"');
        return fake.run(t, o);
      },
    };

    const r = await moreLikeVariant({ root: repo, variants: set, id: b!.id, task, agent, startDevServer: dev.start });

    expect(r.variants.map((v) => v.letter)).toEqual(["a", "b", "c"]);
    expect(r.variants[1]).toBe(b);
    const [na, , nc] = r.variants;
    expect(Object.keys(r.replaced).sort()).toEqual([a!.id, c!.id]);
    expect(na!.branch).toBe("inspa/stand-out-like-b-a");
    expect(nc!.branch).toBe("inspa/stand-out-like-b-c");
    expect(na!.basedOn).toBe("b");
    expect(na!.direction?.name).toBe("Like B #1");
    expect(seen.map((t) => t.basedOn?.letter)).toEqual(["b", "b"]);
    expect(describeDirection({ ...seen[0]!, variant: 0 }).join("\n")).toMatch(/close variation of option B/);
    // Each new option's diff runs from the original base (so Pick applies the whole thing).
    expect(na!.baseCommit).toBe(b!.baseCommit);
    expect(na!.changedFiles).toEqual(["src/App.tsx"]);
    expect(await readFile(path.join(nc!.worktree, "src/App.tsx"), "utf8")).toContain('data-inspa-edit="c"');
    // Old A and C are cleaned up; B is untouched.
    expect(existsSync(a!.worktree)).toBe(false);
    expect(existsSync(c!.worktree)).toBe(false);
    expect(existsSync(b!.worktree)).toBe(true);
    expect(dev.stopped.sort()).toEqual([Number(new URL(a!.url).port), Number(new URL(c!.url).port)].sort());
    expect(branches(repo)).toEqual(["inspa/stand-out-b", "inspa/stand-out-like-b-a", "inspa/stand-out-like-b-c"]);

    // Retrying a "like B" option starts from B's code again.
    const retried: EditTask[] = [];
    const r2 = await regenerateVariant({
      root: repo,
      variants: r.variants,
      id: na!.id,
      task,
      agent: { name: "spy2", run: async (t, o) => (retried.push(t), fake.run(t, o)) },
      startDevServer: dev.start,
    });
    expect(retried[0]!.basedOn?.letter).toBe("b");
    expect(retried[0]!.attempt).toBe(2);
    expect(r2.variants[0]!.branch).toBe("inspa/stand-out-retry-a");

    await cleanupVariants({ root: repo, variants: r2.variants });
    expect(worktrees(repo)).toEqual([]);
    expect(branches(repo)).toEqual([]);
  });

  it("refuses when there is nothing else to replace", async () => {
    const dev = mockStarter();
    const set = await createVariants({ root: repo, n: 1, slug: "solo", task, agent: new FakeAgent(), startDevServer: dev.start });
    await expect(moreLikeVariant({ root: repo, variants: set, id: set[0]!.id, task, agent: new FakeAgent() })).rejects.toThrow(
      /no other options/,
    );
    await cleanupVariants({ root: repo, variants: set });
  });
});
