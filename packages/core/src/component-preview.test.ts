/**
 * Component-scope preview (#260): the edit runs in a scratch worktree, the first usages
 * are shot before/after, Keep makes it one session step, Discard leaves the tree untouched.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import type { EditTask } from "@inspa/agents";
import type { DevServerStarter } from "./devserver.js";
import type { ScreenshotRequest, Screenshotter } from "./handoff.js";
import {
  createComponentPreview,
  discardComponentPreview,
  keepComponentPreview,
  pageUrl,
  previewSummary,
  safePagePath,
  usageSelector,
  usageShotRequests,
} from "./component-preview.js";
import { createSession, SessionConflictError, type Session } from "./session/session.js";
import { cleanupVariants, liveVariantIds } from "./variants.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const task: EditTask = {
  prompt: "Make every summary stand out",
  context: { target: { file: "src/App.tsx", line: 7, component: "App" } },
};
const starter: DevServerStarter = async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => undefined });
const usages = [
  { src: "src/Page.tsx:4:5", text: "<App>" },
  { src: "src/Other.tsx:9:3", text: '<App tone="x">' },
  { src: "src/Third.tsx:2:1" },
  { src: "src/Fourth.tsx:2:1" },
];

/** Writes every requested file except the after close-up of usage 1 (as if it weren't on the page). */
function fakeShooter(log: ScreenshotRequest[][]): Screenshotter {
  return async (reqs) => {
    log.push(reqs);
    const out: string[] = [];
    for (const r of reqs) {
      if (!r.elementOnly) {
        await writeFile(r.pageFile, "png");
        out.push(r.pageFile);
      }
      if (r.elementFile && !r.elementFile.endsWith("usage-1-after.png")) {
        await writeFile(r.elementFile, "png");
        out.push(r.elementFile);
      }
    }
    return out;
  };
}

let dir: string;
let repo: string;
let s: Session;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-cpreview-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  s = await createSession(repo, { name: "Preview test" });
});

afterEach(async () => {
  for (const id of liveVariantIds()) await cleanupVariants({ root: repo, variants: [{ id, branch: "", worktree: "" }] });
  await rm(dir, { recursive: true, force: true });
});

describe("helpers", () => {
  it("selects a usage by its data-inspa-usage stamp", () => {
    expect(usageSelector("src/a.tsx:3:7")).toBe('[data-inspa-usage="src/a.tsx:3:7"]');
    expect(usageSelector('we"ird.tsx:1:1')).toBe('[data-inspa-usage="we\\"ird.tsx:1:1"]');
  });

  it("keeps page paths same-app", () => {
    expect(safePagePath("/billing?x=1#t")).toBe("/billing?x=1#t");
    expect(safePagePath(undefined)).toBe("/");
    expect(safePagePath("https://evil.example/")).toBe("/");
    expect(safePagePath("//evil.example/")).toBe("/");
    expect(pageUrl("http://localhost:5173/whatever", "/billing")).toBe("http://localhost:5173/billing");
  });

  it("asks for one page shot per side plus a close-up of each of the first N usages", () => {
    const { requests, files } = usageShotRequests(usages, { beforeUrl: "http://b/", afterUrl: "http://a/", dir: "/d", max: 2 });
    expect(files).toHaveLength(2);
    expect(requests.map((r) => [r.url, r.selector, !!r.elementOnly])).toEqual([
      ["http://b/", usageSelector(usages[0]!.src), false],
      ["http://b/", usageSelector(usages[1]!.src), true],
      ["http://a/", usageSelector(usages[0]!.src), false],
      ["http://a/", usageSelector(usages[1]!.src), true],
    ]);
    expect(requests[0]!.elementFile).toBe(path.join("/d", "usage-0-before.png"));
    expect(requests[3]!.elementFile).toBe(path.join("/d", "usage-1-after.png"));
  });

  it("summarizes the kept step", () => {
    expect(previewSummary({ component: "Button", usages: [{ src: "a" }] })).toBe("<Button> component edit, previewed across 1 usage");
  });
});

describe("createComponentPreview / keep / discard (#260)", () => {
  it("runs the edit in a scratch worktree, not the working tree, and shoots the first 3 usages", async () => {
    const before = await readFile(path.join(repo, "src/App.tsx"), "utf8");
    const log: ScreenshotRequest[][] = [];
    const p = await createComponentPreview({
      root: repo,
      task,
      agent: new FakeAgent(),
      component: "App",
      file: "src/App.tsx",
      usages,
      startDevServer: starter,
      beforeUrl: "http://localhost:5173/",
      pagePath: "/invoices",
      screenshot: fakeShooter(log),
    });
    // The working tree is untouched; the worktree has the edit.
    expect(await readFile(path.join(repo, "src/App.tsx"), "utf8")).toBe(before);
    expect(await readFile(path.join(p.variant.appDir, "src/App.tsx"), "utf8")).toContain('data-inspa-edit="a"');
    expect(p.variant.branch).toBe("inspa/preview-app-a");
    expect(p.variant.changedFiles).toEqual(["src/App.tsx"]);
    expect(p.src).toBe("src/App.tsx:7");
    // Shots: live app and preview, on the designer's page.
    expect(log).toHaveLength(1);
    expect(new Set(log[0]!.map((r) => r.url))).toEqual(new Set(["http://localhost:5173/invoices", `${new URL(p.variant.url).origin}/invoices`]));
    expect(p.usages).toHaveLength(4);
    expect(p.usages[0]!.before && existsSync(p.usages[0]!.before)).toBe(true);
    expect(p.usages[0]!.after && existsSync(p.usages[0]!.after)).toBe(true);
    expect(p.usages[1]!.before).toBeDefined();
    expect(p.usages[1]!.after).toBeUndefined(); // not found on the preview's page
    expect(p.usages[3]).toEqual({ src: "src/Fourth.tsx:2:1" }); // beyond the first 3: no shots
    expect(p.shotsSkipped).toBeUndefined();
    expect(s.cur).toBe(0);

    await discardComponentPreview({ root: repo, preview: p });
    expect(existsSync(p.variant.worktree)).toBe(false);
    expect(existsSync(p.dir)).toBe(false);
    expect(git(repo, "branch", "--list", p.variant.branch)).toBe("");
    expect(await readFile(path.join(repo, "src/App.tsx"), "utf8")).toBe(before);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("still previews when screenshots fail, and says why", async () => {
    const p = await createComponentPreview({
      root: repo,
      task,
      agent: new FakeAgent(),
      component: "App",
      usages,
      startDevServer: starter,
      beforeUrl: "http://localhost:5173/",
      screenshot: async () => {
        throw new Error("no browser here");
      },
    });
    expect(p.shotsSkipped).toBe("Usage close-ups were skipped: no browser here");
    expect(p.usages.every((u) => !u.before && !u.after)).toBe(true);
    await discardComponentPreview({ root: repo, preview: p });
  });

  it("Keep applies the preview as exactly one session step and removes the preview", async () => {
    const p = await createComponentPreview({ root: repo, task, agent: new FakeAgent(), component: "App", usages: usages.slice(0, 2), startDevServer: starter });
    const edited = await readFile(path.join(p.variant.appDir, "src/App.tsx"), "utf8");
    const cp1 = await keepComponentPreview({ session: s, preview: p });
    expect(await readFile(path.join(repo, "src/App.tsx"), "utf8")).toBe(edited);
    expect(cp1).toMatchObject({
      kind: "prompt",
      prompt: task.prompt,
      component: "App",
      src: "src/App.tsx:7",
      summary: "<App> component edit, previewed across 2 usages",
    });
    expect(s.cur).toBe(1);
    expect(s.checkpoints).toHaveLength(2);
    expect(existsSync(p.variant.worktree)).toBe(false);
    expect(git(repo, "branch", "--list", p.variant.branch)).toBe("");
    expect(liveVariantIds()).toEqual([]);
    expect(cp1.behaviourChange).toBeUndefined(); // the fake agent's usual edit is visual
  });

  it("Visual only (#239): a kept component edit that adds a sort keeps its Behaviour change flag on the step", async () => {
    const p = await createComponentPreview({
      root: repo,
      task: { ...task, prompt: "overdue first fake:sort" },
      agent: new FakeAgent(),
      component: "App",
      usages: [],
      startDevServer: starter,
    });
    expect(p.variant.behaviourChange!.reasons).toEqual([expect.stringMatching(/^src\/App\.tsx: sorting\/logic: /)]);
    const cp1 = await keepComponentPreview({ session: s, preview: p });
    expect(cp1.behaviourChange).toEqual(p.variant.behaviourChange);
  });

  it("Keep refuses on a clash with hand edits and leaves everything as it was", async () => {
    const p = await createComponentPreview({ root: repo, task, agent: new FakeAgent(), component: "App", usages: [], startDevServer: starter });
    const file = path.join(repo, "src/App.tsx");
    const original = await readFile(file, "utf8");
    const lines = original.split("\n");
    lines[6] = `${lines[6]} {/* hand edit */}`;
    await writeFile(file, lines.join("\n"));
    const hand = await readFile(file, "utf8");
    await expect(keepComponentPreview({ session: s, preview: p })).rejects.toBeInstanceOf(SessionConflictError);
    expect(await readFile(file, "utf8")).toBe(hand);
    expect(s.cur).toBe(0);
    expect(existsSync(p.variant.worktree)).toBe(true); // still live: discard or try again
    await discardComponentPreview({ root: repo, preview: p });
  });
});
