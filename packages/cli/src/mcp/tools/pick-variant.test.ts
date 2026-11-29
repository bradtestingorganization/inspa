import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupVariants, listSessions, SCRATCH_DIR } from "@inspa/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { tool } from "./pick-variant.js";
import { tool as variantsTool, type McpVariant } from "./variants.js";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../core/test/fixtures/basic");

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function text(r: { content: Array<{ type: string; text?: string }> }): string {
  return r.content.map((c) => c.text ?? "").join("\n");
}

function branches(repo: string): string[] {
  return git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/inspa/").split("\n").filter(Boolean);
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
  repo = mkdtempSync(path.join(tmpdir(), "inspa-mcp-pick-"));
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

async function makeOptions(count = 3): Promise<McpVariant[]> {
  const r = await variantsTool.run({ prompt: "Make the summary stand out", src: "src/App.tsx:7:7", count }, { root: repo });
  expect(r.isError).toBeFalsy();
  made = JSON.parse(r.content[1]!.text!).variants as McpVariant[];
  expect(made).toHaveLength(count);
  return made;
}

describe("pick_option MCP tool (was pick_variant)", () => {
  it("has an object schema requiring branch", () => {
    expect(tool.name).toBe("pick_option");
    expect(tool.inputSchema.type).toBe("object");
    expect(tool.inputSchema.required).toEqual(["branch"]);
  });

  it("picks B: its change lands in the working tree as a session step and every option branch is gone", async () => {
    const [, b] = await makeOptions(3);
    const r = await tool.run({ branch: b!.branch }, { root: repo });
    expect(r.isError, text(r)).toBeFalsy();
    const app = readFileSync(path.join(repo, "src/App.tsx"), "utf8");
    expect(app).toContain('data-inspa-edit="b"');
    expect(app).not.toContain('data-inspa-edit="a"');
    expect(app).not.toContain('data-inspa-edit="c"');
    expect(branches(repo)).toEqual([]);
    for (const v of made) expect(existsSync(path.join(repo, SCRATCH_DIR, "worktrees", v.id))).toBe(false);
    expect(text(r)).toContain("Applied option B");
    const out = JSON.parse(r.content[1]!.text!);
    expect(out).toMatchObject({ ok: true, branch: b!.branch, files: ["src/App.tsx"], step: 1 });
    const sessions = await listSessions(repo);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.checkpoints[1]!.kind).toBe("variant");
  });

  it("keepOthers: true removes only the picked option", async () => {
    const [a, b, c] = await makeOptions(3);
    const r = await tool.run({ branch: a!.branch, keepOthers: true }, { root: repo });
    expect(r.isError, text(r)).toBeFalsy();
    expect(readFileSync(path.join(repo, "src/App.tsx"), "utf8")).toContain('data-inspa-edit="a"');
    expect(branches(repo)).toEqual([b!.branch, c!.branch]);
    expect(existsSync(path.join(repo, SCRATCH_DIR, "worktrees", b!.id))).toBe(true);
  });

  it("refuses clashing working-tree edits, lists the files and changes nothing", async () => {
    const [, b] = await makeOptions(2);
    const file = path.join(repo, "src/App.tsx");
    const edited = readFileSync(file, "utf8").replace("<section\n", '<section id="mine"\n');
    writeFileSync(file, edited);
    const r = await tool.run({ branch: b!.branch }, { root: repo });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("src/App.tsx");
    expect(JSON.parse(r.content[1]!.text!)).toEqual({ ok: false, reason: "conflict", files: ["src/App.tsx"] });
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(branches(repo)).toEqual(made.map((v) => v.branch));
  });

  it("refuses branch names outside inspa/ and branches that don't exist", async () => {
    await makeOptions(1);
    for (const branch of ["main", "feature/x", "inspa/make-the-summary-stand-out-z", "inspa/../main", ""]) {
      const r = await tool.run({ branch }, { root: repo });
      expect(r.isError, branch).toBe(true);
    }
    expect((await tool.run({}, { root: repo })).isError).toBe(true);
    expect((await tool.run({ branch: made[0]!.branch, keepOthers: "yes" }, { root: repo })).isError).toBe(true);
    expect(branches(repo)).toEqual([made[0]!.branch]);
  });
});
