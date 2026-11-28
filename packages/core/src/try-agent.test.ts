import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeAgent } from "./agent/claude.js";
import { FakeAgent } from "./agent/fake.js";
import { main, parseTryAgentArgs } from "./try-agent-cli.js";
import { DEFAULT_DEMO_DIR, firstJsxLine, tryAgent } from "./try-agent.js";

const demoStatus = () => execFileSync("git", ["status", "--porcelain", "--", DEFAULT_DEMO_DIR], { encoding: "utf8" });

describe("try-agent helpers", () => {
  it("finds the first JSX line", () => {
    expect(firstJsxLine("import x from 'y';\nfunction A() {\n  return (\n    <table>\n")).toBe(4);
    expect(() => firstJsxLine("const a = 1;")).toThrow(/--line/);
  });

  it("parses CLI args", () => {
    expect(parseTryAgentArgs(["--prompt", "denser", "--file", "src/App.tsx", "--line", "7", "--keep"])).toEqual({
      prompt: "denser",
      file: "src/App.tsx",
      line: 7,
      keep: true,
    });
    expect(parseTryAgentArgs(["-h"])).toBe("help");
    expect(() => parseTryAgentArgs([])).toThrow(/--prompt is required/);
    expect(() => parseTryAgentArgs(["--prompt", "x", "--line", "0"])).toThrow(/positive integer/);
  });
});

describe("tryAgent with the FakeAgent (offline)", () => {
  it("edits a temp copy, prints the events and diff, and leaves the demo untouched", async () => {
    const before = demoStatus();
    const out: string[] = [];
    const r = await tryAgent({ prompt: "make it denser", agentName: "fake", log: (l) => out.push(l) });
    const text = out.join("\n");

    expect(r.agent).toBe("fake");
    expect(r.context.target).toMatchObject({ file: "src/billing/InvoiceTable.tsx", line: 11, component: "InvoiceTable" });
    expect(r.context.tokens?.some((t) => t.name === "--color-accent")).toBe(true);
    expect(r.result.changedFiles).toEqual(["src/billing/InvoiceTable.tsx"]);
    expect(r.diff).toContain(`+    <table data-inspa-edit="a" style={{ backgroundColor: "var(--inspa-fake-a, #fde68a)" }} className="invoice-table">`);
    expect(text).toContain("[status] FakeAgent");
    expect(text).toContain("[file-changed]");
    expect(text).toContain("diff --git a/src/billing/InvoiceTable.tsx");
    expect(existsSync(r.dir)).toBe(false);
    expect(demoStatus()).toBe(before);
  });

  it("CLI main honours --file/--line and --keep", async () => {
    const out: string[] = [];
    const code = await main(["--prompt", "x", "--file", "src/billing/InvoiceTable.tsx", "--line", "14", "--keep"], {
      agent: new FakeAgent(),
      log: (l) => out.push(l),
    });
    expect(code).toBe(0);
    const kept = out.find((l) => l.startsWith("Kept the temp copy: "))!.slice("Kept the temp copy: ".length);
    try {
      expect(existsSync(kept)).toBe(true);
      expect(out.join("\n")).toContain(`<th data-inspa-edit="a"`);
    } finally {
      const { rm } = await import("node:fs/promises");
      await rm(kept, { recursive: true, force: true });
    }
  });
});

describe("try-agent with Claude unavailable", () => {
  it("exits 1 with a message naming the sign-in step and the reinstall command", async () => {
    // Same failure the real adapter raises when the SDK isn't installed; injected so tests never load the SDK.
    const query = () => {
      throw new Error("Cannot find package '@anthropic-ai/claude-agent-sdk'");
    };
    const errors: string[] = [];
    const code = await main(["--prompt", "x"], { agent: new ClaudeAgent({ query }), log: () => {}, error: (l) => errors.push(l) });
    expect(code).toBe(1);
    const msg = errors.join("\n");
    expect(msg).toContain("run `claude` and sign in");
    expect(msg).toContain("npm ci");
    expect(msg).toContain("INSPA_AGENT=fake");
  });

  it("rejects a missing prompt with usage and exit 2", async () => {
    const errors: string[] = [];
    expect(await main([], { error: (l) => errors.push(l) })).toBe(2);
    expect(errors.join("\n")).toContain("Usage:");
  });
});
