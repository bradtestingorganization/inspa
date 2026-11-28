import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCheckReport } from "../../check.js";
import { NO_FINDINGS, tool } from "./check.js";

const TOKENS_CSS = `:root {
  --color-accent: #2b59ff;
  --space-2: 8px;
  --space-4: 16px;
}
`;
const BASE_CSS = `.card {
  color: var(--color-accent);
}
`;

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" });
}
function write(root: string, p: string, text: string) {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
}
function makeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "inspa-mcp-check-"));
  dirs.push(root);
  git(root, "init", "-q", "-b", "main");
  write(root, "src/tokens.css", TOKENS_CSS);
  write(root, "src/Card.css", BASE_CSS);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return root;
}
const textOf = (r: { content: Array<{ type: string; text?: string }> }) => (r.content[0] as { text: string }).text;

describe("mcp tool: check", () => {
  it("has the contract shape", () => {
    expect(tool.name).toBe("check");
    expect(tool.inputSchema).toMatchObject({ type: "object", properties: { base: { type: "string" } } });
  });

  it("returns the same findings as runCheckReport, with messages and suggested lines", async () => {
    const root = makeRepo();
    write(root, "src/Card.css", `.card {\n  color: var(--color-accent);\n  background: #2b59ff;\n  padding: 12px;\n  margin: 16px;\n}\n`);
    const res = await tool.run({}, { root });
    expect(res.isError).toBeFalsy();
    const doc = JSON.parse(textOf(res));
    const expected = runCheckReport(root).report.findings;
    expect(expected.length).toBeGreaterThan(0);
    const pick = (f: { file: string; line: number; kind: string }) => ({ file: f.file, line: f.line, kind: f.kind });
    expect(doc.findings.map(pick)).toEqual(expected.map(pick));
    const colour = doc.findings.find((f: { kind: string }) => f.kind === "color");
    expect(colour).toMatchObject({ file: "src/Card.css", line: 3, severity: "error", value: "#2b59ff", suggestion: "--color-accent" });
    expect(colour.message).toContain("var(--color-accent)");
    expect(colour.suggestedLine).toBe("  background: var(--color-accent);");
    expect(doc.summary).toMatch(/^1 error, \d+ warnings?: use var\(--color-accent\) instead of #2b59ff$/);
  });

  it("returns the no-findings text on a clean diff", async () => {
    const root = makeRepo();
    write(root, "src/Card.css", `.card {\n  color: var(--color-accent);\n  padding: var(--space-4);\n}\n`);
    const res = await tool.run({ base: "main" }, { root });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(textOf(res)).summary).toBe(NO_FINDINGS);
  });

  it("returns isError for a bad base ref", async () => {
    const root = makeRepo();
    const res = await tool.run({ base: "no-such-ref" }, { root });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Unknown --base ref: no-such-ref/);
  });

  it("returns isError for a non-string base", async () => {
    const res = await tool.run({ base: 42 }, { root: makeRepo() });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/base/);
  });

  it("returns isError outside a git repo", async () => {
    const root = mkdtempSync(join(tmpdir(), "inspa-mcp-nogit-"));
    dirs.push(root);
    const res = await tool.run({}, { root });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Not inside a git repository/);
  });
});
