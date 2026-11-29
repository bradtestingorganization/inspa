import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupVariants, SCRATCH_DIR, writeAgentControls } from "@inspa/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lockedRefusal, MAX_COUNT, OPEN_HINT, tool, type McpVariant } from "./variants.js";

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
    expect(out).toContain("npx inspa");
    // Left in place for the board.
    expect(existsSync(path.join(repo, SCRATCH_DIR, "worktrees", variants[0]!.id))).toBe(true);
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
});
