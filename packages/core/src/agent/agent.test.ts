import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ClaudeAgent,
  FakeAgent,
  applyFakeEdit,
  parseFakeStyles,
  parseFakeStateStyles,
  applyCssRule,
  buildClaudePrompt,
  buildClaudeContent,
  claudePromptInput,
  checkToolUse,
  fakeEditFor,
  getAgent,
  scopedFiles,
  variantLetter,
  OpenAIAgent,
  OPENAI_MODELS,
  OPENAI_DEFAULT_MODEL,
  codexClientOptions,
  codexThreadOptions,
  CODEX_CONFIG,
  openaiModelId,
  AgentError,
  type CodexEvent,
  type CodexInput,
  type CodexLike,
  type CodexThreadOptions,
  type AgentEvent,
  type EditTask,
  type SdkMessage,
} from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-core-"));
  await cp(FIXTURE, dir, { recursive: true });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const task = (line: number, variant?: number, file = "src/App.tsx"): EditTask => ({
  prompt: "make it pop",
  context: { target: { file, line, component: "App" } },
  ...(variant === undefined ? {} : { variant }),
});

describe("variantLetter / fakeEditFor", () => {
  it("maps indexes to letters", () => {
    expect([0, 1, 2, 25, 26, 27].map(variantLetter)).toEqual(["a", "b", "c", "z", "aa", "ab"]);
  });
  it("gives each variant a distinct, documented edit", () => {
    expect(fakeEditFor(0)).toEqual({ marker: "a", backgroundColor: "var(--inspa-fake-a, #fde68a)" });
    expect(fakeEditFor(1)).toEqual({ marker: "b", backgroundColor: "var(--inspa-fake-b, #bfdbfe)" });
    expect(fakeEditFor(2)).toEqual({ marker: "c", backgroundColor: "var(--inspa-fake-c, #bbf7d0)" });
  });
});

describe("FakeAgent", () => {
  it("adds a marker and a token-backed style to a simple element", async () => {
    const events: AgentEvent[] = [];
    const result = await new FakeAgent().run(task(6), { cwd: dir, onEvent: (e) => events.push(e) });
    const src = await readFile(join(dir, "src/App.tsx"), "utf8");
    expect(src.split(/\r?\n/)[5]).toBe(`      <h1 data-inspa-edit="a" style={{ backgroundColor: "var(--inspa-fake-a, #fde68a)" }}>Invoices</h1>`);
    expect(result.changedFiles).toEqual(["src/App.tsx"]);
    expect(result.summary).toContain('data-inspa-edit="a"');
    expect(events.map((e) => e.type)).toEqual(["status", "file-changed", "status"]);
  });

  it("gives variant N a different predictable edit", async () => {
    await new FakeAgent().run(task(6, 2), { cwd: dir });
    const src = await readFile(join(dir, "src/App.tsx"), "utf8");
    expect(src).toContain(`<h1 data-inspa-edit="c" style={{ backgroundColor: "var(--inspa-fake-c, #bbf7d0)" }}>`);
  });

  it("keeps an existing style object on a multi-line tag", async () => {
    await new FakeAgent().run(task(7, 1), { cwd: dir });
    const lines = (await readFile(join(dir, "src/App.tsx"), "utf8")).split(/\r?\n/);
    expect(lines[6]).toBe(`      <section data-inspa-edit="b"`);
    expect(lines[8]).toBe(`        style={{ ...({ padding: "var(--space-2)" }), backgroundColor: "var(--inspa-fake-b, #bfdbfe)" }}`);
    expect(lines[9]).toBe(`        aria-label="Summary"`);
  });

  it("re-applying replaces the previous fake edit instead of stacking", async () => {
    const agent = new FakeAgent();
    await agent.run(task(7, 0), { cwd: dir });
    await agent.run(task(7, 1), { cwd: dir });
    await agent.run(task(6, 0), { cwd: dir });
    await agent.run(task(6, 1), { cwd: dir });
    const src = await readFile(join(dir, "src/App.tsx"), "utf8");
    expect(src.match(/data-inspa-edit/g)).toHaveLength(2);
    expect(src).toContain(`style={{ ...({ padding: "var(--space-2)" }), backgroundColor: "var(--inspa-fake-b, #bfdbfe)" }}`);
    expect(src).toContain(`<h1 data-inspa-edit="b" style={{ backgroundColor: "var(--inspa-fake-b, #bfdbfe)" }}>`);
  });

  it("handles components, arrow functions and braces inside strings", async () => {
    await new FakeAgent().run(task(13), { cwd: dir });
    const src = await readFile(join(dir, "src/App.tsx"), "utf8");
    expect(src).toContain(
      `<Button data-inspa-edit="a" style={{ backgroundColor: "var(--inspa-fake-a, #fde68a)" }} variant="primary" onClick={() => alert("{not a brace}")}>`,
    );
  });

  it("handles spread props and self-closing tags", async () => {
    await new FakeAgent().run(task(2, 0, "src/Button.tsx"), { cwd: dir });
    const src = await readFile(join(dir, "src/Button.tsx"), "utf8");
    expect(src).toContain(
      `<button data-inspa-edit="a" style={{ backgroundColor: "var(--inspa-fake-a, #fde68a)" }} {...props} className={\`btn btn-\${props.variant}\`} />`,
    );
  });

  it("applies the design canvas's `- prop: value` lines as style entries (#190)", () => {
    const prompt = [
      "Apply these visual changes made on the Inspa design canvas.",
      "",
      "<Button> at src/App.tsx:1 (this instance only, at its call site):",
      "- padding-left: var(--space-5) (token --space-5)",
      "- width: 181px (off-system)",
      "- move <Button> (src/App.tsx:1) before <Button> (src/App.tsx:0)",
    ].join("\n");
    const styles = parseFakeStyles(prompt);
    expect(styles).toEqual([
      ["paddingLeft", "var(--space-5)"],
      ["width", "181px"],
    ]);
    const once = applyFakeEdit(`const x = <Button>New invoice</Button>;\n`, { line: 1 }, 0, styles);
    expect(once.source).toBe(`const x = <Button data-inspa-edit="a" style={{ paddingLeft: "var(--space-5)", width: "181px" }}>New invoice</Button>;\n`);
    // A second design edit merges into the first; a shorthand replaces its sides.
    const twice = applyFakeEdit(once.source, { line: 1 }, 0, [["padding", "var(--space-2)"]]);
    expect(twice.source).toContain(`style={{ width: "181px", padding: "var(--space-2)" }}`);
    // An existing style expression is kept, as for the background colour.
    const kept = applyFakeEdit(`<a style={base}>x</a>`, { line: 1 }, 0, [["width", "180px"]]);
    expect(kept.source).toBe(`<a data-inspa-edit="a" style={{ ...(base), width: "180px" }}>x</a>`);
    // A plain prompt has no style lines.
    expect(parseFakeStyles("make it denser\n- not a style")).toEqual([]);
  });

  it("uses the column to pick a later tag on the same line", () => {
    const out = applyFakeEdit(`const x = <a><b>hi</b></a>;\n`, { line: 1, column: 14 });
    expect(out.tag).toBe("b");
    expect(out.source).toContain(`<a><b data-inspa-edit="a"`);
  });

  it("fails clearly when the line has no JSX tag", async () => {
    await expect(new FakeAgent().run(task(1), { cwd: dir })).rejects.toThrow(/No JSX opening tag found on line 1/);
  });

  it("refuses files outside cwd", async () => {
    await expect(new FakeAgent().run(task(1, 0, "../outside.tsx"), { cwd: dir })).rejects.toThrow(/outside the project/);
  });

  it("honours an aborted signal without editing", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(new FakeAgent().run(task(6), { cwd: dir, signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
    const src = await readFile(join(dir, "src/App.tsx"), "utf8");
    expect(src).not.toContain("data-inspa-edit");
  });
});

describe("getAgent", () => {
  it("defaults to claude and honours INSPA_AGENT=fake", () => {
    expect(getAgent(undefined).name).toBe("claude");
    expect(getAgent("").name).toBe("claude");
    expect(getAgent("fake").name).toBe("fake");
    expect(getAgent(" Claude ").name).toBe("claude");
  });
  it("INSPA_FAKE_HOLD_FILE holds the fake agent until that file exists", async () => {
    const before = process.env.INSPA_FAKE_HOLD_FILE;
    const hold = join(dir, "release");
    process.env.INSPA_FAKE_HOLD_FILE = hold;
    try {
      let settled = false;
      const done = getAgent("fake")
        .run(task(6), { cwd: dir })
        .finally(() => (settled = true));
      await new Promise((r) => setTimeout(r, 200));
      expect(settled).toBe(false);
      expect(await readFile(join(dir, "src/App.tsx"), "utf8")).not.toContain("data-inspa-edit");
      await writeFile(hold, "", "utf8");
      await done;
      expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toContain('data-inspa-edit="a"');
    } finally {
      if (before === undefined) delete process.env.INSPA_FAKE_HOLD_FILE;
      else process.env.INSPA_FAKE_HOLD_FILE = before;
    }
  });
  it("rejects unknown agents", () => {
    expect(() => getAgent("gpt")).toThrow(/Unknown INSPA_AGENT/);
    expect(() => getAgent("gpt")).toThrow(/claude, fake, openai/);
  });
  it("picks the OpenAI provider and passes it the model (#530)", () => {
    expect(getAgent("openai").name).toBe("openai");
    expect(getAgent(" OpenAI ").name).toBe("openai");
    expect((getAgent("openai", { model: "gpt-6-luna" }) as OpenAIAgent).model).toBe("gpt-6-luna");
    expect((getAgent("openai", { model: "default" }) as OpenAIAgent).model).toBeUndefined();
  });
  it("falls back to INSPA_MODEL for the OpenAI model", () => {
    const before = process.env.INSPA_MODEL;
    process.env.INSPA_MODEL = "gpt-6-sol";
    try {
      expect((getAgent("openai") as OpenAIAgent).model).toBe("gpt-6-sol");
      expect((getAgent("openai", { model: "gpt-6-astra" }) as OpenAIAgent).model).toBe("gpt-6-astra");
    } finally {
      if (before === undefined) delete process.env.INSPA_MODEL;
      else process.env.INSPA_MODEL = before;
    }
  });
});

/** A Codex client stub: records thread options and input, replays `events` (a list or a function of the input). */
function stubCodex(events: CodexEvent[] | ((input: CodexInput) => CodexEvent[] | Promise<CodexEvent[]>)) {
  const seen: { options?: CodexThreadOptions; input?: CodexInput; signal?: AbortSignal } = {};
  const codex: CodexLike = {
    startThread(options) {
      seen.options = options;
      return {
        async runStreamed(input, turn) {
          seen.input = input;
          seen.signal = turn?.signal;
          const list = typeof events === "function" ? await events(input) : events;
          return {
            events: (async function* () {
              for (const e of list) yield e;
            })(),
          };
        },
      };
    },
  };
  return { codex, seen };
}

const msg = (text: string): CodexEvent => ({ type: "item.completed", item: { id: `m-${text.length}`, type: "agent_message", text } });

describe("OpenAIAgent (no real AI: a stubbed Codex client, #530)", () => {
  it("exports a static model list with one default", () => {
    expect(OPENAI_MODELS.filter((m) => m.default).map((m) => m.id)).toEqual([OPENAI_DEFAULT_MODEL]);
    expect(new Set(OPENAI_MODELS.map((m) => m.id)).size).toBe(OPENAI_MODELS.length);
    for (const m of OPENAI_MODELS) expect(m.hint.length).toBeGreaterThan(0);
    expect(openaiModelId(" default ")).toBeUndefined();
    expect(openaiModelId("")).toBeUndefined();
    expect(openaiModelId(" gpt-6-luna ")).toBe("gpt-6-luna");
  });

  it("sandboxes edits to cwd (workspace-write, no network) and plans read-only", () => {
    expect(codexThreadOptions(dir, "edit", "gpt-6-luna")).toEqual({
      model: "gpt-6-luna",
      sandboxMode: "workspace-write",
      workingDirectory: dir,
      skipGitRepoCheck: true,
      approvalPolicy: "never",
      networkAccessEnabled: false,
      webSearchMode: "disabled",
    });
    const plan = codexThreadOptions(dir, "plan");
    expect(plan.sandboxMode).toBe("read-only");
    expect(plan).not.toHaveProperty("model");
  });

  it("streams events, tracks changed files and returns the summary", async () => {
    const { codex, seen } = stubCodex([
      { type: "thread.started", thread_id: "t1" },
      { type: "turn.started" },
      { type: "item.started", item: { id: "c1", type: "command_execution", command: "rg Invoices src", status: "in_progress" } },
      { type: "item.completed", item: { id: "c1", type: "command_execution", command: "rg Invoices src", status: "completed", exit_code: 0 } },
      { type: "item.completed", item: { id: "f1", type: "file_change", status: "completed", changes: [{ path: join(dir, "src/App.tsx"), kind: "update" }] } },
      { type: "item.completed", item: { id: "f2", type: "file_change", status: "failed", changes: [{ path: "src/never.tsx", kind: "add" }] } },
      msg("Headline: Bigger header\nMade the header bigger."),
      { type: "turn.completed", usage: {} },
    ]);
    const events: AgentEvent[] = [];
    const agent = new OpenAIAgent({ codex, model: "gpt-6.1-sol" });
    const result = await agent.run(task(6), { cwd: dir, onEvent: (e) => events.push(e) });
    // #1370: a one-element edit runs scoped, and the result says so.
    expect(result).toEqual({ changedFiles: ["src/App.tsx"], summary: "Made the header bigger.", headline: "Bigger header", mode: "scoped" });
    expect(seen.options).toMatchObject({ model: "gpt-6.1-sol", workingDirectory: dir, sandboxMode: "workspace-write" });
    // Same prompt assembly as Claude (the scoped prompt names the element's files).
    expect(seen.input).toBe(buildClaudePrompt(task(6), { scopedFiles: scopedFiles(task(6), dir)! }));
    expect(events.map((e) => e.type)).toEqual(["status", "tool", "file-changed", "text"]);
    expect(events[2]).toMatchObject({ file: "src/App.tsx", message: "Editing src/App.tsx" });
  });

  it("refuses a change outside cwd", async () => {
    const { codex } = stubCodex([
      { type: "item.completed", item: { id: "f1", type: "file_change", status: "completed", changes: [{ path: join(dir, "..", "evil.ts"), kind: "add" }] } },
    ]);
    await expect(new OpenAIAgent({ codex }).run(task(6), { cwd: dir })).rejects.toThrow(/outside the project/);
  });

  it("stops after maxTurns steps", async () => {
    const steps: CodexEvent[] = [1, 2, 3].map((i) => ({
      type: "item.started",
      item: { id: `c${i}`, type: "command_execution", command: "ls", status: "in_progress" },
    }));
    const { codex, seen } = stubCodex([...steps, msg("done")]);
    await expect(new OpenAIAgent({ codex, maxTurns: 2 }).run(task(6), { cwd: dir })).rejects.toThrow(/error_max_turns/);
    expect(seen.signal?.aborted).toBe(true);
  });

  it("surfaces Codex failures", async () => {
    const failed = stubCodex([{ type: "turn.failed", error: { message: "model not found" } }]);
    await expect(new OpenAIAgent({ codex: failed.codex }).run(task(6), { cwd: dir })).rejects.toThrow(/failed: model not found/);
    const errored = stubCodex([{ type: "error", message: "stream closed" }]);
    await expect(new OpenAIAgent({ codex: errored.codex }).run(task(6), { cwd: dir })).rejects.toThrow(/stream closed/);
  });

  it("classifies a Codex auth failure and a missing CLI (#1222)", async () => {
    const auth = stubCodex([{ type: "turn.failed", error: { message: "unexpected status 401 Unauthorized: Missing bearer authentication" } }]);
    const err = await new OpenAIAgent({ codex: auth.codex }).run(task(6), { cwd: dir }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect(err).toMatchObject({ kind: "auth", provider: "openai", message: expect.stringMatching(/OpenAI Codex run failed: unexpected status 401/) });
    expect((err as AgentError).hint).toMatch(/signed out of Codex/);
    const missing: CodexLike = {
      startThread() {
        throw Object.assign(new Error("spawn /x/codex ENOENT"), { code: "ENOENT" });
      },
    };
    await expect(new OpenAIAgent({ codex: missing }).plan({ prompt: "x", n: 2, context: task(6).context }, { cwd: dir })).rejects.toMatchObject({
      kind: "not-installed",
    });
  });

  it("treats top-level error events as retries: status only, unless the turn never completes", async () => {
    const { codex } = stubCodex([
      { type: "turn.started" },
      { type: "error", message: "Reconnecting... 2/5" },
      msg("Tightened the rows."),
      { type: "turn.completed" },
    ]);
    const events: string[] = [];
    const out = await new OpenAIAgent({ codex }).run(task(6), { cwd: dir, onEvent: (e) => events.push(e.message) });
    expect(out.summary).toContain("Tightened the rows.");
    expect(events).toContain("Codex: Reconnecting... 2/5");
  });

  it("passes OPENAI_API_KEY (or CODEX_API_KEY, which wins) to the SDK as apiKey", () => {
    expect(codexClientOptions({})).toEqual({ config: CODEX_CONFIG });
    expect(codexClientOptions({ OPENAI_API_KEY: " sk-open " })).toEqual({ config: CODEX_CONFIG, apiKey: "sk-open" });
    expect(codexClientOptions({ CODEX_API_KEY: "sk-codex", OPENAI_API_KEY: "sk-open" }).apiKey).toBe("sk-codex");
    expect(codexClientOptions({ CODEX_API_KEY: " ", OPENAI_API_KEY: "sk-open" }).apiKey).toBe("sk-open");
  });

  it("honours an aborted signal", async () => {
    const { codex } = stubCodex([msg("never")]);
    const ac = new AbortController();
    ac.abort();
    await expect(new OpenAIAgent({ codex }).run(task(6), { cwd: dir, signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("passes reference images as temp files before the text, then removes them (#269)", async () => {
    let files: string[] = [];
    let bytes = "";
    const { codex } = stubCodex(async (input) => {
      const parts = input as Exclude<CodexInput, string>;
      files = parts.flatMap((p) => (p.type === "local_image" ? [p.path] : []));
      bytes = (await readFile(files[0]!)).toString("base64");
      expect(parts.at(-1)).toMatchObject({ type: "text" });
      expect((parts.at(-1) as { text: string }).text).toContain("attached a reference image");
      return [msg("Matched the mock.")];
    });
    const t: EditTask = { ...task(6), images: [{ mediaType: "image/png", data: "iVBORw0KGgo=" }] };
    await new OpenAIAgent({ codex }).run(t, { cwd: dir });
    expect(files).toHaveLength(1);
    expect(files[0]!.startsWith(dir)).toBe(false);
    expect(files[0]).toMatch(/\.png$/);
    expect(bytes).toBe("iVBORw0KGgo=");
    await expect(readFile(files[0]!)).rejects.toThrow();
  });

  it("plans read-only and returns the JSON answer unchanged", async () => {
    const answer = '{"directions":[{"name":"Compact","changes":["less padding"]}]}';
    const { codex, seen } = stubCodex([msg(answer)]);
    const out = await new OpenAIAgent({ codex }).plan({ prompt: "tidy", n: 2, context: task(6).context }, { cwd: dir });
    expect(out).toBe(answer);
    expect(seen.options?.sandboxMode).toBe("read-only");
    expect(String(seen.input)).toContain("Plan exactly 2");
    const writes = stubCodex([
      { type: "item.completed", item: { id: "f", type: "file_change", status: "completed", changes: [{ path: "src/App.tsx", kind: "update" }] } },
    ]);
    await expect(new OpenAIAgent({ codex: writes.codex }).plan({ prompt: "x", n: 2, context: task(6).context }, { cwd: dir })).rejects.toThrow(/read-only/);
  });
});

describe("ClaudeAgent (no real AI: checks and a stubbed SDK)", () => {
  it("allows file tools inside cwd only", () => {
    expect(checkToolUse("Edit", { file_path: join(dir, "src/App.tsx") }, dir).behavior).toBe("allow");
    expect(checkToolUse("Read", { file_path: "src/App.tsx" }, dir).behavior).toBe("allow");
    expect(checkToolUse("Grep", { pattern: "x", path: dir }, dir).behavior).toBe("allow");
    expect(checkToolUse("Write", { file_path: join(dir, "..", "evil.ts") }, dir).behavior).toBe("deny");
    expect(checkToolUse("Read", { file_path: "/etc/passwd" }, dir).behavior).toBe("deny");
    expect(checkToolUse("Bash", { command: "rm -rf /" }, dir).behavior).toBe("deny");
    expect(checkToolUse("WebFetch", { url: "https://example.com" }, dir).behavior).toBe("deny");
  });

  it("streams events, tracks changed files and returns the summary", async () => {
    let seenOptions: Record<string, unknown> = {};
    const query = (params: { prompt: unknown; options: Record<string, unknown> }) => {
      seenOptions = params.options;
      const canUseTool = params.options.canUseTool as (n: string, i: Record<string, unknown>) => Promise<{ behavior: string }>;
      return (async function* (): AsyncGenerator<SdkMessage> {
        yield { type: "assistant", message: { content: [{ type: "text", text: "Looking at the header" }] } };
        const input = { file_path: join(dir, "src/App.tsx") };
        yield { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input }] } };
        expect((await canUseTool("Edit", input)).behavior).toBe("allow");
        expect((await canUseTool("Bash", { command: "ls" })).behavior).toBe("deny");
        yield { type: "result", subtype: "success", result: "Made the header bigger." };
      })();
    };
    const events: AgentEvent[] = [];
    const result = await new ClaudeAgent({ query }).run(task(6), { cwd: dir, onEvent: (e) => events.push(e) });
    // #1370: a one-element edit runs scoped, and the result says so.
    expect(result).toEqual({
      changedFiles: ["src/App.tsx"],
      summary: "Made the header bigger.",
      headline: "Made the header bigger",
      mode: "scoped",
      announced: true,
    });
    expect(seenOptions.cwd).toBe(dir);
    expect(seenOptions.disallowedTools).toContain("Bash");
    expect(events.map((e) => e.type)).toEqual(["status", "text", "tool", "file-changed"]);
  });

  it("runs the Claude Code it found, read on every run (#1390)", async () => {
    const seen: unknown[] = [];
    const query = (params: { prompt: unknown; options: Record<string, unknown> }) => {
      seen.push(params.options.pathToClaudeCodeExecutable);
      return (async function* (): AsyncGenerator<SdkMessage> {
        yield { type: "result", subtype: "success", result: "Done." };
      })();
    };
    const found: { path?: string } = {};
    const agent = new ClaudeAgent({ query, executable: () => found.path });
    await agent.plan({ prompt: "x", n: 2, context: task(6).context }, { cwd: dir }).catch(() => undefined);
    found.path = "/home/d/.local/bin/claude";
    await agent.plan({ prompt: "x", n: 2, context: task(6).context }, { cwd: dir }).catch(() => undefined);
    expect(seen).toEqual([undefined, "/home/d/.local/bin/claude"]);
  });

  it("classifies a sign-in failure and a rate limit (#1222)", async () => {
    const failing = (errors: string[]) => () =>
      (async function* (): AsyncGenerator<SdkMessage> {
        yield { type: "result", subtype: "error_during_execution", errors };
      })();
    const auth = await new ClaudeAgent({ query: failing(["Invalid API key · Please run /login"]) }).run(task(6), { cwd: dir }).catch((e: unknown) => e);
    expect(auth).toBeInstanceOf(AgentError);
    expect(auth).toMatchObject({ kind: "auth", provider: "claude", message: expect.stringMatching(/^Claude run failed \(error_during_execution\)/) });
    expect((auth as AgentError).hint).toMatch(/signed out of Claude Code/);
    await expect(
      new ClaudeAgent({ query: failing(["Claude AI usage limit reached|1762790400"]) }).plan({ prompt: "x", n: 2, context: task(6).context }, { cwd: dir }),
    ).rejects.toMatchObject({ kind: "rate-limited" });
  });

  it("sends reference images as image content blocks before the text (#269)", async () => {
    const images = [
      { mediaType: "image/png" as const, data: "iVBORw0KGgo=", name: "mock.png" },
      { mediaType: "image/webp" as const, data: "UklGRg==" },
    ];
    const t: EditTask = { ...task(6), images };
    const blocks = buildClaudeContent(t);
    expect(blocks.slice(0, 2)).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
      { type: "image", source: { type: "base64", media_type: "image/webp", data: "UklGRg==" } },
    ]);
    expect(blocks[2]).toMatchObject({ type: "text" });
    expect((blocks[2] as { text: string }).text).toContain("attached 2 reference images");
    // Without images the prompt stays a plain string (and says nothing about images).
    expect(typeof claudePromptInput(task(6))).toBe("string");
    expect(claudePromptInput(task(6))).not.toContain("reference image");

    let seen: unknown;
    const query = (params: { prompt: unknown; options: Record<string, unknown> }) => {
      seen = params.prompt;
      return (async function* (): AsyncGenerator<SdkMessage> {
        yield { type: "result", subtype: "success", result: "Matched the mock." };
      })();
    };
    await new ClaudeAgent({ query }).run(t, { cwd: dir });
    const msgs: unknown[] = [];
    for await (const m of seen as AsyncIterable<unknown>) msgs.push(m);
    expect(msgs).toEqual([{ type: "user", message: { role: "user", content: blocks }, parent_tool_use_id: null }]);
  });

  it("FakeAgent reports how many reference images it received (#269)", async () => {
    const events: AgentEvent[] = [];
    const t: EditTask = { ...task(6), images: [{ mediaType: "image/png", data: "AA==" }] };
    const result = await new FakeAgent().run(t, { cwd: dir, onEvent: (e) => events.push(e) });
    expect(events.map((e) => e.message)).toContain("FakeAgent: received 1 image");
    expect(result.summary).toMatch(/\(with 1 reference image\)$/);
  });

  it("denies a tool call still in flight after Stop (#1177)", async () => {
    const controller = new AbortController();
    const decisions: string[] = [];
    const query = (params: { prompt: unknown; options: Record<string, unknown> }) => {
      const canUseTool = params.options.canUseTool as (n: string, i: Record<string, unknown>) => Promise<{ behavior: string }>;
      return (async function* (): AsyncGenerator<SdkMessage> {
        const input = { file_path: join(dir, "src/App.tsx") };
        yield { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input }] } };
        decisions.push((await canUseTool("Edit", input)).behavior);
        controller.abort();
        decisions.push((await canUseTool("Edit", input)).behavior);
        decisions.push((await canUseTool("Read", input)).behavior);
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      })();
    };
    await expect(new ClaudeAgent({ query }).run(task(6), { cwd: dir, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(decisions).toEqual(["allow", "deny", "deny"]);
  });

  it("surfaces SDK errors", async () => {
    const query = () =>
      (async function* (): AsyncGenerator<SdkMessage> {
        yield { type: "result", subtype: "error_max_turns", errors: ["too many turns"] };
      })();
    await expect(new ClaudeAgent({ query }).run(task(6), { cwd: dir })).rejects.toThrow(/error_max_turns/);
  });
});

describe("FakeAgent state lines (#265)", () => {
  const CSS = `.btn--primary {\n  background: var(--color-accent);\n}\n\n.btn--primary:hover {\n  background: var(--color-accent-hover);\n}\n`;

  it("parses state style lines and the rule to edit", () => {
    const prompt = [
      "- padding: var(--space-3) (token --space-3)",
      "- :hover background-color: var(--color-success) (token --color-success)",
      "- :hover rule: .btn--primary:hover in src/components/Button.css",
    ].join("\n");
    expect(parseFakeStyles(prompt)).toEqual([["padding", "var(--space-3)"]]);
    expect(parseFakeStateStyles(prompt)).toEqual([
      {
        state: "hover",
        styles: [["background-color", "var(--color-success)"]],
        rule: { selector: ".btn--primary:hover", file: "src/components/Button.css" },
      },
    ]);
  });

  it("edits the named rule: background-color replaces the background shorthand, others are appended", () => {
    const out = applyCssRule(CSS, ".btn--primary:hover", [
      ["background-color", "var(--color-success)"],
      ["color", "var(--x)"],
    ]);
    expect(out).toBe(
      `.btn--primary {\n  background: var(--color-accent);\n}\n\n.btn--primary:hover {\n  background: var(--color-success);\n  color: var(--x);\n}\n`,
    );
  });

  it("adds the rule when the file has none", () => {
    const out = applyCssRule(".a { color: red; }\n", ".a:focus-visible", [["outline", "none"]]);
    expect(out).toBe(".a { color: red; }\n\n.a:focus-visible {\n  outline: none;\n}\n");
  });
});
