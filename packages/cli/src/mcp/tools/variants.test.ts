import { inspaHere } from "../../inspa-command.js";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkpoint, cleanupVariants, createSession, dirBytes, SCRATCH_DIR, writeAgentControls, type BundleMeasurer } from "@inspa/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lockedRefusal, makeOptionsTool, MAX_COUNT, metricsLine, OPEN_HINT, optionRules, tool, type McpVariant } from "./variants.js";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../core/test/fixtures/basic");

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function text(r: { content: Array<{ type: string; text?: string }> }): string {
  return r.content.map((c) => c.text ?? "").join("\n");
}

function parsed(r: { content: Array<{ type: string; text?: string }> }): { variants: McpVariant[]; hint: string } {
  return JSON.parse(r.content[1]!.text!);
}

let repo: string;
let made: McpVariant[] = [];
const savedAgent = process.env.INSPA_AGENT;

beforeAll(() => {
  process.env.INSPA_AGENT = "fake";
});
afterAll(() => {
  if (savedAgent === undefined) delete process.env.INSPA_AGENT;
  else process.env.INSPA_AGENT = savedAgent;
});

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), "inspa-mcp-variants-"));
  cpSync(FIXTURE, repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  made = [];
});

afterEach(async () => {
  await cleanupVariants({
    root: repo,
    variants: made.map((v) => ({ id: v.id, branch: v.branch, worktree: path.join(repo, SCRATCH_DIR, "worktrees", v.id) })),
  });
  rmSync(repo, { recursive: true, force: true });
});

describe("make_options MCP tool (was variants)", () => {
  it("has an object schema requiring prompt and src", () => {
    expect(tool.name).toBe("make_options");
    expect(tool.inputSchema.type).toBe("object");
    expect(tool.inputSchema.required).toEqual(["prompt", "src"]);
  });

  it("count: 2 creates 2 variant branches with different changes and lists them", async () => {
    const r = await tool.run({ prompt: "Make the summary stand out", src: "src/App.tsx:7:7", count: 2 }, { root: repo });
    expect(r.isError).toBeFalsy();
    const { variants, hint } = parsed(r);
    made = variants;
    expect(hint).toBe(OPEN_HINT);
    expect(variants.map((v) => v.branch)).toEqual(["inspa/make-the-summary-stand-out-a", "inspa/make-the-summary-stand-out-b"]);
    for (const v of variants) {
      expect(git(repo, "rev-parse", "--verify", `refs/heads/${v.branch}`)).toMatch(/^[0-9a-f]{40}$/);
      expect(v.filesChanged).toEqual(["src/App.tsx"]);
      expect(v.summary.length).toBeGreaterThan(0);
    }
    const a = git(repo, "diff", "main", variants[0]!.branch);
    const b = git(repo, "diff", "main", variants[1]!.branch);
    expect(a).toContain('data-inspa-edit="a"');
    expect(b).toContain('data-inspa-edit="b"');
    expect(a).not.toBe(b);
    const out = text(r);
    expect(out).toContain("Created 2 options");
    for (const v of variants) expect(out).toContain(v.branch);
    expect(out).toContain(inspaHere());
    // Left in place for the board.
    expect(existsSync(path.join(repo, SCRATCH_DIR, "worktrees", variants[0]!.id))).toBe(true);
  });

  it("starts from the session's latest step, so work that isn't committed is in every option", async () => {
    const session = await createSession(repo, { name: "Design session" });
    writeFileSync(path.join(repo, "src/New.tsx"), "export const New = () => <p>new</p>;\n");
    await checkpoint(session, { kind: "prompt", prompt: "a new page" });
    const r = await tool.run({ prompt: "Make the summary stand out", src: "src/App.tsx:7:7", count: 1 }, { root: repo });
    made = parsed(r).variants;
    expect(git(repo, "show", `${made[0]!.branch}:src/New.tsx`)).toContain("new");
    expect(made[0]!.filesChanged).toEqual(["src/App.tsx"]);
    expect(text(r)).not.toContain("not included");
  });

  it("says so when there are changes no step holds", async () => {
    writeFileSync(path.join(repo, "src/New.tsx"), "export const New = 1;\n");
    const r = await tool.run({ prompt: "Make the summary stand out", src: "src/App.tsx:7:7", count: 1 }, { root: repo });
    made = parsed(r).variants;
    expect(text(r)).toContain("Your uncommitted changes in 1 file are not included");
  });

  it.each([0, MAX_COUNT + 1, 2.5, "3"])("count %j is an error", async (count) => {
    const r = await tool.run({ prompt: "x", src: "src/App.tsx:7", count }, { root: repo });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/count/);
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
  });

  it.each(["src/Nope.tsx:3", "src/App.tsx:9999", "../outside.tsx:1", "not-a-location"])("unresolvable src %j is an error", async (src) => {
    const r = await tool.run({ prompt: "x", src, count: 1 }, { root: repo });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/Couldn't resolve `src`/);
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
  });

  it("missing prompt is an error", async () => {
    const r = await tool.run({ src: "src/App.tsx:7" }, { root: repo });
    expect(r.isError).toBe(true);
  });

  it("guardrails: refuses a locked element before any agent runs, with the edit runner's sentence (#143)", async () => {
    writeAgentControls(repo, { lock: "src/App.tsx:7" });
    const r = await tool.run({ prompt: "Make the summary stand out", src: "src/App.tsx:7:7", count: 2 }, { root: repo });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe(lockedRefusal("src/App.tsx:7"));
    expect(text(r)).toMatch(/is locked from the agent/);
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
  });

  it("guardrails: each option's run is told the house rules and the designer's controls, as an edit run is (#143)", () => {
    expect(optionRules(repo)).toBeUndefined();
    mkdirSync(path.join(repo, "inspa"), { recursive: true });
    writeFileSync(path.join(repo, "inspa", "rules.md"), "- Never use pure black.\n");
    writeAgentControls(repo, { lock: "src/App.tsx:9" });
    const rules = optionRules(repo)!;
    expect(rules).toContain("Never use pure black.");
    expect(rules).toContain("Designer controls (set by the designer in Inspa for this project):");
    expect(rules).toContain("- Locked: leave these elements exactly as they are (markup, classes, styles and text): src/App.tsx:9.");
  });

  it("option metrics (#456): every option carries the check pass's numbers; no bundle size when the app can't be built", async () => {
    const r = await tool.run({ prompt: "Make the summary stand out", src: "src/App.tsx:7:7", count: 3 }, { root: repo });
    expect(r.isError).toBeFalsy();
    const { variants } = parsed(r);
    made = variants;
    expect(variants).toHaveLength(3);
    const out = text(r);
    for (const v of variants) {
      expect(typeof v.metrics?.onSystem).toBe("number");
      expect(v.metrics?.contrastIssues).toBe(0);
      // The fixture has no Vite installed: it can't be built, so the size change is left out, never 0.
      expect("bundleDeltaBytes" in v.metrics!).toBe(false);
      expect(out).toContain(`${v.id} (branch ${v.branch})`);
    }
    expect(out).toMatch(/on-system \d+% · contrast 0 issues\)/);
    expect(out).not.toMatch(/bundle/);
  });

  it("option metrics (#456): the bundle size change where the app builds, in the JSON and the text", async () => {
    const built: string[] = [];
    // A stand-in build: the bytes of the app's src/ folder.
    const measure: BundleMeasurer = async (appDir) => {
      built.push(path.basename(appDir));
      return dirBytes(path.join(appDir, "src"));
    };
    const r = await makeOptionsTool({ measureBundle: measure }).run({ prompt: "Make the summary stand out", src: "src/App.tsx:7:7", count: 2 }, { root: repo });
    expect(r.isError).toBeFalsy();
    const { variants } = parsed(r);
    made = variants;
    for (const v of variants) {
      expect(v.metrics?.bundleDeltaBytes).toBeGreaterThan(0);
      expect(text(r)).toContain(`bundle +${v.metrics!.bundleDeltaBytes} B`);
    }
    expect(built.filter((d) => d.endsWith("-base"))).toHaveLength(1);
    expect(git(repo, "worktree", "list")).not.toMatch(/-base\b/);
  });

  it("metricsLine says only what was measured", () => {
    expect(metricsLine(undefined)).toBe("");
    expect(metricsLine({ onSystem: 0.94, contrastIssues: 1, bundleDeltaBytes: 2867 })).toBe("on-system 94% · contrast 1 issue · bundle +2.8 KB");
    expect(metricsLine({ contrastIssues: 0, bundleDeltaBytes: -77 })).toBe("contrast 0 issues · bundle -77 B");
    expect(metricsLine({ bundleDeltaBytes: 0, lcpDeltaMs: 12.4 })).toBe("bundle ±0 B · LCP +12 ms");
  });
});
