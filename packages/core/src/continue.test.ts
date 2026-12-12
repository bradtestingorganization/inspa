/**
 * "Continue with this option" (#208): a variant's diff becomes a session step in the
 * main working tree, options of options branch from that step, and conflicts change nothing.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FAKE_USAGE, FakeAgent } from "./agent/fake.js";
import type { EditTask } from "@inspa/agents";
import type { DevServerStarter } from "./devserver.js";
import { applyStep, checkpoint, createSession, handEditedFiles, SessionConflictError, undo, type Session } from "./session/session.js";
import { readStepShots } from "./session/shots.js";
import { cleanupVariants, continueWithVariant, createVariants, liveVariantIds, variantPatch } from "./variants.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const task: EditTask = {
  prompt: "Make the summary stand out",
  context: { target: { file: "src/App.tsx", line: 7, component: "App" } },
};
const starter: DevServerStarter = async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => undefined });

let dir: string;
let repo: string;
let s: Session;

let templateDir: string;
let template: string;

// Build the committed fixture repo once per file (`git init` + commit is ~6 git spawns) and copy it per test (#432).
beforeAll(async () => {
  templateDir = await mkdtemp(path.join(tmpdir(), "inspa-continue-tpl-"));
  template = path.join(templateDir, "repo");
  await cp(FIXTURE, template, { recursive: true });
  git(template, "init", "-q", "-b", "main");
  git(template, "config", "user.email", "test@example.com");
  git(template, "config", "user.name", "Test");
  git(template, "config", "commit.gpgsign", "false");
  git(template, "add", "-A");
  git(template, "commit", "-q", "-m", "init");
});

afterAll(async () => {
  await rm(templateDir, { recursive: true, force: true });
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-continue-"));
  repo = path.join(dir, "repo");
  // A plain copy of the committed template: each test still gets its own repo (#432).
  await cp(template, repo, { recursive: true });
  s = await createSession(repo, { name: "Continue test" });
});

afterEach(async () => {
  for (const id of liveVariantIds()) await cleanupVariants({ root: repo, variants: [{ id, branch: "", worktree: "" }] });
  await rm(dir, { recursive: true, force: true });
});

const make = (from?: string) =>
  createVariants({ root: repo, n: 3, slug: "summary", task, agent: new FakeAgent(), startDevServer: starter, ...(from ? { from } : {}) });

const read = (dir: string, f = "src/App.tsx") => readFile(path.join(dir, f), "utf8");

describe("continueWithVariant (#208)", () => {
  it("applies option B into the working tree as a variant step and removes every option", async () => {
    const variants = await make();
    const b = variants[1]!;
    const optionB = await read(b.appDir);
    const head = git(repo, "rev-parse", "HEAD");

    const cp1 = await continueWithVariant({ session: s, variant: b, variants, prompt: task.prompt, src: "src/App.tsx:7", component: "App" });

    expect(await read(repo)).toBe(optionB);
    expect(cp1).toMatchObject({ kind: "variant", prompt: task.prompt, summary: "option B", src: "src/App.tsx:7" });
    // #995: each option carries its run's usage; the step records the whole set's, summed per field.
    for (const v of variants) expect(v.usage).toEqual(FAKE_USAGE);
    expect(cp1.usage).toMatchObject({ provider: "fake", model: "fake", inputTokens: 300, outputTokens: 60 });
    expect(cp1.usage?.costUsd).toBeCloseTo(0.003, 10);
    expect(s.cur).toBe(1);
    expect(s.checkpoints).toHaveLength(2);
    // Every worktree and branch is gone; HEAD and the index are untouched.
    for (const v of variants) {
      expect(existsSync(v.worktree)).toBe(false);
      expect(git(repo, "branch", "--list", v.branch)).toBe("");
    }
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("");
    // The step can be undone like any other.
    await undo(s);
    expect(await read(repo)).toBe(await readFile(path.join(FIXTURE, "src/App.tsx"), "utf8"));
  });

  it("Visual only (#239): a fake:sort option is flagged and its step keeps the flag; a visual option has none", async () => {
    const visual = await make();
    expect(visual.map((v) => v.behaviourChange)).toEqual([undefined, undefined, undefined]);
    const plain = await continueWithVariant({ session: s, variant: visual[0]!, variants: visual, prompt: task.prompt });
    expect(plain.behaviourChange).toBeUndefined();

    const sortTask = { ...task, prompt: "overdue first fake:sort" };
    const sorted = await createVariants({ root: repo, n: 2, slug: "sorted", task: sortTask, agent: new FakeAgent(), startDevServer: starter, from: plain.sha });
    for (const v of sorted) expect(v.behaviourChange!.reasons).toEqual([expect.stringMatching(/^src\/App\.tsx: sorting\/logic: "const fakeOverdueFirst = /)]);
    const cp2 = await continueWithVariant({ session: s, variant: sorted[1]!, variants: sorted, prompt: sortTask.prompt });
    expect(cp2).toMatchObject({ kind: "variant", behaviourChange: { reasons: sorted[1]!.behaviourChange!.reasons } });
    expect(s.checkpoints[s.cur]!.behaviourChange).toEqual(sorted[1]!.behaviourChange);
  });

  it("screenshots every option into the new step before removing them (#671)", async () => {
    const variants = await make();
    const b = variants[1]!;
    const urls: string[] = [];
    const cp1 = await continueWithVariant({
      session: s,
      variant: b,
      variants,
      prompt: task.prompt,
      shots: {
        screenshot: async (reqs) => {
          for (const r of reqs) {
            // The option's worktree is still there while it is shot.
            expect(variants.some((v) => v.url === r.url && existsSync(v.worktree))).toBe(true);
            urls.push(r.url);
            await writeFile(r.pageFile, "png");
          }
          return reqs.map((r) => r.pageFile);
        },
      },
    });
    expect(urls).toEqual(variants.map((v) => v.url));
    const [m] = await readStepShots(s);
    expect(m).toMatchObject({ n: 1, sha: cp1.sha });
    expect(m!.options!.map((o) => [o.letter, o.label, o.page, !!o.picked])).toEqual([
      ["a", "Option A", "1-option-a.png", false],
      ["b", "Option B", "1-option-b.png", true],
      ["c", "Option C", "1-option-c.png", false],
    ]);
    expect(m!.options![0]!.summary).toBeTruthy();
    for (const v of variants) expect(existsSync(v.worktree)).toBe(false);
  });

  it("a picked option gets the main app's before and after shots too, beside the options (#1369)", async () => {
    const variants = await make();
    const b = variants[1]!;
    const original = await read(repo);
    const main: string[] = [];
    let tracked: { after: Promise<unknown>; step: number } | undefined;
    const cp1 = await continueWithVariant({
      session: s,
      variant: b,
      variants,
      prompt: task.prompt,
      shots: {
        screenshot: async (reqs) => {
          for (const r of reqs) await writeFile(r.pageFile, "option");
          return reqs.map((r) => r.pageFile);
        },
      },
      stepShots: {
        url: "http://main/invoices",
        selector: '[data-inspa-src^="src/App.tsx:7:"]',
        conditions: { width: 1280, height: 800, route: "/invoices" },
        screenshot: async (reqs) => {
          const r = reqs[0]!;
          // The before shot is taken while the main app still has the old code; the after one once the option is in.
          main.push(`${/-(before|after)-page/.exec(r.pageFile)![1]} ${(await read(repo)) === original ? "old" : "new"}`);
          await writeFile(r.pageFile, "main");
          return [r.pageFile];
        },
      },
      onStepShots: (after, step) => (tracked = { after, step }),
    });
    expect(tracked?.step).toBe(1);
    await tracked!.after;
    expect(main).toEqual(["before old", "after new"]);
    const [m] = await readStepShots(s);
    expect(m).toMatchObject({
      n: 1,
      sha: cp1.sha,
      before: { page: "1-before-page.png" },
      after: { page: "1-after-page.png" },
      conditions: { width: 1280, height: 800, route: "/invoices" },
    });
    // The option shots are still there.
    expect(m!.options!.map((o) => o.page)).toEqual(["1-option-a.png", "1-option-b.png", "1-option-c.png"]);
  });

  it("a failing option screenshot never fails the pick (#671)", async () => {
    const variants = await make();
    await continueWithVariant({
      session: s,
      variant: variants[0]!,
      variants,
      prompt: task.prompt,
      shots: {
        screenshot: async () => {
          throw new Error("no browser");
        },
      },
    });
    expect(s.cur).toBe(1);
    const [m] = await readStepShots(s);
    expect(m!.options!.every((o) => !o.page && o.skipped?.includes("no browser"))).toBe(true);
  });

  it("options on a prototype screen (#436): each worktree serves the uncommitted draft (#28), and Continue applies its edit", async () => {
    const proto = "inspa/drafts/settings/A.tsx";
    const page = "export default function Prototype() {\n  return (\n    <main>\n      <h1>Settings</h1>\n    </main>\n  );\n}\n";
    await mkdir(path.join(repo, "inspa/drafts/settings"), { recursive: true });
    await writeFile(path.join(repo, proto), page);
    await checkpoint(s, { kind: "prompt", prompt: "New screen: Settings" });
    const protoTask: EditTask = { prompt: "make it pop", context: { target: { file: proto, line: 3, component: "Prototype" } } };
    const variants = await createVariants({ root: repo, n: 2, slug: "settings", task: protoTask, agent: new FakeAgent(), startDevServer: starter });
    for (const [i, v] of variants.entries()) {
      expect(await read(v.appDir, proto)).toContain(`data-inspa-edit="${"ab"[i]}"`);
      expect(v.changedFiles).toEqual([proto]);
      // The option's patch is only the agent's change to the prototype.
      const patch = (await variantPatch(repo, v)).toString();
      expect(patch).toContain(proto);
      expect(patch).not.toContain("new file");
    }
    const b = variants[1]!;
    await continueWithVariant({ session: s, variant: b, variants, prompt: protoTask.prompt, src: `${proto}:3` });
    expect(await read(repo, proto)).toContain('data-inspa-edit="b"');
    // Only the draft itself, still uncommitted: nothing else is left behind.
    expect(git(repo, "status", "--porcelain")).toBe("?? inspa/");
    await undo(s);
    expect(await read(repo, proto)).toBe(page);
  });

  it("options of an option branch from the latest step", async () => {
    const first = await make();
    await continueWithVariant({ session: s, variant: first[1]!, variants: first, prompt: task.prompt });
    const afterB = await read(repo);

    const second = await make(s.checkpoints[s.cur]!.sha);
    expect(second[0]!.baseCommit).toBe(s.checkpoints[1]!.sha);
    // The diff of a second-round option is only its own change, on top of B.
    const patch = (await variantPatch(repo, second[2]!)).toString();
    expect(patch).toContain('data-inspa-edit="b"');
    expect(patch).toContain('data-inspa-edit="c"');
    expect(afterB).toContain('data-inspa-edit="b"');

    await continueWithVariant({ session: s, variant: second[2]!, variants: second, prompt: "again" });
    expect(await read(repo)).toContain('data-inspa-edit="c"');
    expect(s.checkpoints.map((c) => c.kind)).toEqual(["manual", "variant", "variant"]);
  });

  it("refuses cleanly when the same lines were hand-edited: nothing applied, options kept", async () => {
    const variants = await make();
    const b = variants[1]!;
    // Hand-edit the line the options change.
    const original = await read(repo);
    const lines = original.split("\n");
    expect(lines[6]!.trim()).toBe("<section");
    lines[6] = '      <section data-hand="1"';
    const handEdited = lines.join("\n");
    expect(handEdited).not.toBe(original);
    await writeFile(path.join(repo, "src/App.tsx"), handEdited);

    const err = await continueWithVariant({ session: s, variant: b, variants, prompt: task.prompt }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionConflictError);
    expect((err as SessionConflictError).files).toEqual(["src/App.tsx"]);
    expect((err as Error).message).toMatch(/Nothing was changed/);
    expect(await read(repo)).toBe(handEdited);
    expect(s.cur).toBe(0);
    expect(s.checkpoints).toHaveLength(1);
    for (const v of variants) expect(existsSync(v.worktree)).toBe(true);
    await cleanupVariants({ root: repo, variants });
  });

  it("keeps non-overlapping hand edits as their own step", async () => {
    const variants = await make();
    await writeFile(path.join(repo, "notes.txt"), "mine\n");
    await continueWithVariant({ session: s, variant: variants[0]!, variants, prompt: task.prompt });
    expect(s.checkpoints.map((c) => c.kind)).toEqual(["manual", "manual", "variant"]);
    expect(s.checkpoints[1]!.summary).toBe("Edits made outside Inspa");
    expect(await read(repo, "notes.txt")).toBe("mine\n");
    expect(await handEditedFiles(s)).toEqual([]);
  });
});

describe("applyStep", () => {
  it("rejects an empty patch", async () => {
    await expect(applyStep(s, Buffer.alloc(0), { kind: "variant" })).rejects.toThrow(/didn't change any files/);
  });

  it("drops the redo tail like checkpoint does", async () => {
    await writeFile(path.join(repo, "a.txt"), "1\n");
    await checkpoint(s, { kind: "manual" });
    await undo(s);
    const base = git(repo, "rev-parse", "HEAD");
    await writeFile(path.join(repo, "b.txt"), "b\n");
    git(repo, "add", "b.txt");
    git(repo, "commit", "-qm", "b");
    const patch = execFileSync("git", ["diff", "--binary", base, "HEAD"], { cwd: repo });
    git(repo, "reset", "-q", "--hard", base);
    await applyStep(s, patch, { kind: "variant", summary: "option A" });
    expect(s.checkpoints).toHaveLength(2);
    expect(s.checkpoints[1]!.summary).toBe("option A");
    expect(await read(repo, "b.txt")).toBe("b\n");
  });
});
