/**
 * #1761: the copies a refused edit keeps in `.inspa/recovered/` never leave the person's machine
 * through Inspa: not in a session checkpoint, not on a handoff branch, not in an option's
 * worktree or branch, not in a share packet. `.inspa/` ignores itself (`*`), and the project here
 * has no `.gitignore` of its own, so nothing else keeps them out.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FakeAgent } from "../agent/fake.js";
import type { AgentAdapter, EditTask, RunOptions } from "@inspa/agents";
import { defaultRunner, type CommandRunner } from "../handoff.js";
import { handoffSession } from "../session/handoff.js";
import { checkpoint, createSession } from "../session/session.js";
import { collectReviewData, renderReviewHtml } from "../share/packet.js";
import { cleanupVariants, createVariants, type Variant } from "../variants.js";
import { runEdit } from "./run.js";

const PAIR = `export function Pair() {
  return (
    <section>
      <h2>Pair</h2>
      <p className="hint">plain a</p>
      <p className="lede">plain b</p>
    </section>
  );
}
`;
const SAVED = "// saved by someone else";
const MARK = "recovered";

let dir: string;
let root: string;
const made: Variant[] = [];
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-landing-recovered-"));
  root = join(dir, "work");
  const bare = join(dir, "remote.git");
  git(dir, "init", "-q", "--bare", "-b", "main", bare);
  await mkdir(join(root, "src"), { recursive: true });
  git(root, "init", "-q", "-b", "main");
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["commit.gpgsign", "false"],
  ] as const)
    git(root, "config", k, v);
  await writeFile(join(root, "src/Pair.tsx"), PAIR);
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "init");
  git(root, "remote", "add", "origin", bare);
  git(root, "push", "-q", "-u", "origin", "main");
});
afterEach(async () => {
  await cleanupVariants({ root, variants: made.splice(0) }).catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

/** Every file under `rel` (recursively), root-relative. */
async function filesUnder(rel: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (r: string): Promise<void> => {
    for (const e of await readdir(join(root, r), { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) await walk(`${r}/${e.name}`);
      else out.push(`${r}/${e.name}`);
    }
  };
  await walk(rel);
  return out;
}

it("copies a refused edit kept are in no checkpoint, handoff branch, option or share packet", async () => {
  const s = await createSession(root, { name: "Recovered" });

  // A refused edit: someone adds a line above while the agent runs, and the agent, which says what it
  // writes (read at that moment, so this does not depend on a clock), changes the element's neighbour.
  const agent: AgentAdapter = {
    name: "fake",
    async run(_task: EditTask, opts: RunOptions) {
      const file = join(root, "src/Pair.tsx");
      writeFileSync(file, `${SAVED}\n${readFileSync(file, "utf8")}`);
      opts.beforeWrite?.(file);
      writeFileSync(file, readFileSync(file, "utf8").replace('<p className="hint">', '<p className="hint red">'));
      return { changedFiles: ["src/Pair.tsx"], summary: "done", announced: true };
    },
  };
  const job = runEdit({ root, selection: { src: "src/Pair.tsx:6:7", component: "Pair" }, prompt: "make this text red", agent });
  for await (const e of job) void e;
  const last = await job.result;
  expect(last.type).toBe("error");
  const kept = await filesUnder(`.inspa/${MARK}`);
  expect(kept.length).toBeGreaterThan(0);
  expect(git(root, "status", "--porcelain", "--untracked-files=all")).not.toContain(".inspa");

  // A step of the session after it.
  await writeFile(join(root, "src/Pair.tsx"), `${SAVED}\n${PAIR.replace("plain a", "plain A")}`);
  const cp = await checkpoint(s, { kind: "prompt", prompt: "capital A", src: "src/Pair.tsx:6:7", component: "Pair" });
  expect(git(root, "ls-tree", "-r", "--name-only", cp.sha)).not.toContain(".inspa");

  // Handoff: the branch it builds.
  const run: CommandRunner = async (cmd, args, opts) => (cmd === "gh" ? { code: 127, stdout: "", stderr: "spawn gh ENOENT" } : defaultRunner(cmd, args, opts));
  const handed = await handoffSession(s, { baseRef: "main", run, gh: false });
  expect(git(root, "ls-tree", "-r", "--name-only", handed.branch)).not.toContain(".inspa");

  // Share: the review page and what a packet is built from.
  const data = await collectReviewData(s);
  expect(JSON.stringify(data)).not.toContain(`.inspa/${MARK}`);
  expect(renderReviewHtml(data)).not.toContain(`.inspa/${MARK}`);

  // Options: their worktrees and branches.
  const variants = await createVariants({
    root,
    n: 2,
    slug: "recovered",
    task: { prompt: "make it pop", context: { target: { file: "src/Pair.tsx", line: 6, component: "Pair" } } },
    agent: new FakeAgent(),
    startDevServer: async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => {} }),
  });
  made.push(...variants);
  expect(variants).toHaveLength(2);
  for (const v of variants) {
    expect(existsSync(join(v.worktree, ".inspa", MARK))).toBe(false);
    expect(git(root, "ls-tree", "-r", "--name-only", v.branch)).not.toContain(".inspa");
  }
  // And the copies are still where they were.
  expect(await filesUnder(`.inspa/${MARK}`)).toEqual(kept);
}, 60_000);
