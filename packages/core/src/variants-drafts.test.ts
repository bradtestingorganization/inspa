// Options get the main tree's drafts (#28, PR #118): seedDrafts copies inspa/drafts into each option's worktree and
// commits them there as "Inspa: drafts", so the option's patch from its baseCommit holds only the agent's change.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import type { EditTask } from "./agent/types.js";
import type { DevServerStarter } from "./devserver.js";
import { cleanupVariants, createVariants, variantPatch } from "./variants.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const task: EditTask = { prompt: "Make the summary stand out", context: { target: { file: "src/App.tsx", line: 7, component: "App" } } };
const start: DevServerStarter = async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => undefined });

let dir: string;
let repo: string;

const write = async (f: string, text: string) => {
  await mkdir(path.dirname(path.join(repo, f)), { recursive: true });
  await writeFile(path.join(repo, f), text);
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-variants-drafts-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await write("inspa/drafts/welcome/A.tsx", "export default () => <main>Welcome</main>;\n");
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

describe("seedDrafts (#28)", () => {
  it("copies new and edited drafts into each option, commits them as 'Inspa: drafts', and keeps them out of the option's patch", async () => {
    await write("inspa/drafts/welcome/A.tsx", "export default () => <main>Welcome back</main>;\n"); // edited, not committed
    await write("inspa/drafts/billing/A.tsx", "export default () => <main>Billing</main>;\n"); // new, not committed
    const head = git(repo, "rev-parse", "HEAD");
    const variants = await createVariants({ root: repo, n: 2, slug: "Summary", task, agent: new FakeAgent(), startDevServer: start });
    try {
      for (const v of variants) {
        expect(await readFile(path.join(v.worktree, "inspa/drafts/welcome/A.tsx"), "utf8")).toContain("Welcome back");
        expect(await readFile(path.join(v.worktree, "inspa/drafts/billing/A.tsx"), "utf8")).toContain("Billing");
        expect(v.baseCommit).not.toBe(head);
        expect(git(repo, "log", "-1", "--format=%s", v.baseCommit)).toBe("Inspa: drafts");
        expect(git(repo, "rev-parse", `${v.baseCommit}^`)).toBe(head);
        expect(git(repo, "diff", "--name-only", head, v.baseCommit).split("\n")).toEqual(["inspa/drafts/billing/A.tsx", "inspa/drafts/welcome/A.tsx"]);
        expect(git(repo, "diff", "--name-only", v.baseCommit, v.branch)).toBe("src/App.tsx");
        expect((await variantPatch(repo, v)).toString("utf8")).not.toContain("inspa/drafts/");
      }
      // The main working tree keeps its uncommitted drafts as they were.
      expect(execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: repo, encoding: "utf8" }).split("\n").filter(Boolean).sort()).toEqual([
        " M inspa/drafts/welcome/A.tsx",
        "?? inspa/drafts/billing/A.tsx",
      ]);
    } finally {
      await cleanupVariants({ root: repo, variants });
    }
  });

  it("drafts that match the commit add no commit: the option starts at head", async () => {
    const head = git(repo, "rev-parse", "HEAD");
    const variants = await createVariants({ root: repo, n: 1, slug: "Summary", task, agent: new FakeAgent(), startDevServer: start });
    try {
      expect(variants[0]!.baseCommit).toBe(head);
      expect(git(repo, "diff", "--name-only", head, variants[0]!.branch)).toBe("src/App.tsx");
    } finally {
      await cleanupVariants({ root: repo, variants });
    }
  });
});
