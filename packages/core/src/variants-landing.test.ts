import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import type { AgentAdapter } from "./agent/types.js";
import { cleanupVariants, createVariants } from "./variants.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-variants-landing-"));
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
  await cleanupVariants(repo).catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

/**
 * #1592 for options: each option's agent works in its own git worktree, made from a commit. A file
 * saved in the project while the options are being made is not in any of them, so it cannot move
 * the element under an option's agent, even one that goes by the line it was told.
 */
describe("options are made in worktrees: a save in the project during the run does not reach them", () => {
  it("a line added above the element in the project leaves every option's edit on the selected element", async () => {
    const app = path.join(repo, "src/App.tsx");
    const before = await readFile(app, "utf8");
    const selectedLine = before.split("\n")[6]!;
    const fake = new FakeAgent({ locate: "line" });
    const agent: AgentAdapter = {
      name: "fake",
      async run(task, opts) {
        await writeFile(app, `// saved by someone else\n${await readFile(app, "utf8")}`);
        return fake.run(task, opts);
      },
    };
    const variants = await createVariants({
      root: repo,
      n: 2,
      slug: "landing",
      task: { prompt: "make it pop", context: { target: { file: "src/App.tsx", line: 7, component: "App" } } },
      agent,
      startDevServer: async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => {} }),
    });
    expect(variants).toHaveLength(2);
    for (const v of variants) {
      const lines = (await readFile(path.join(v.worktree, "src/App.tsx"), "utf8")).split("\n");
      expect(lines[0]).toBe(before.split("\n")[0]);
      expect(lines[6]).toContain("data-inspa-edit");
      expect(lines[6]!.trimStart().startsWith(selectedLine.trim().split(/[\s>]/)[0]!)).toBe(true);
      expect(lines.filter((l) => l.includes("data-inspa-edit"))).toHaveLength(1);
    }
    // The project keeps the other person's save, and nothing else.
    const now = await readFile(app, "utf8");
    expect(now.startsWith("// saved by someone else\n")).toBe(true);
    expect(now.replace(/^(\/\/ saved by someone else\n)+/, "")).toBe(before);
  });
});
