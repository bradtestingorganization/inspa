/**
 * ClaudeAgent's two modes on the cold path (#1370) and the warm agent (#1371), with no real
 * AI: an injected `query` (the cold path) and an injected `startup` that plays the Claude Agent
 * SDK's `startup()` → `WarmQuery.query(streamingInput)` (the warm path).
 */
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ClaudeAgent,
  DISALLOWED_TOOLS,
  SCOPED_DISALLOWED_TOOLS,
  checkToolUse,
  type QueryFn,
  type SdkMessage,
  type SdkUserMessage,
  type ToolDecision,
} from "./claude.js";
import { MAX_WARM_EDITS, WarmPool, type StartupFn, type WarmQueryLike } from "./claude-warm.js";
import { getAgent } from "./index.js";
import { SCOPED_TOOLS, WIDER_MARKER } from "./mode.js";
import type { AgentEvent, EditTask } from "./types.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-claude-warm-"));
  await cp(FIXTURE, dir, { recursive: true });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const TOKENS = [{ name: "--space-3", value: "12px", file: "src/tokens.css" }];
const task = (over: Partial<EditTask> = {}, tokens = TOKENS): EditTask => ({
  prompt: "more padding",
  context: { target: { file: "src/App.tsx", line: 7, column: 7, component: "App" }, surroundingSource: '<section className="summary">', surroundingStartLine: 7, tokens },
  ...over,
});
/** A task on elements in two files: it runs open. */
const openTask = (): EditTask => ({ ...task(), context: { ...task().context, also: [{ target: { file: "src/Button.tsx", line: 2 } }] } });

type Permit = (tool: string, input: Record<string, unknown>) => Promise<ToolDecision>;
type Hook = (input: { hook_event_name: string; tool_name: string; tool_input: unknown }) => Promise<{ hookSpecificOutput?: { permissionDecision?: string } }>;

/** What the SDK does with a tool call: the PreToolUse hooks first, then (for a call that asks) the permission callback. */
function toolGate(options: Record<string, unknown>) {
  const hooks = ((options.hooks as { PreToolUse?: Array<{ hooks: Hook[] }> } | undefined)?.PreToolUse ?? []).flatMap((m) => m.hooks);
  const permit = options.canUseTool as Permit;
  return {
    hooks,
    /** A tool call that asks for permission (a write, or anything outside the project). */
    async ask(tool: string, input: Record<string, unknown>): Promise<boolean> {
      for (const hook of hooks) {
        const out = await hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input });
        if (out.hookSpecificOutput?.permissionDecision === "deny") return false;
      }
      return (await permit(tool, input)).behavior === "allow";
    },
    /** A tool call the CLI allows by itself (a read inside the project): only the hooks see it. */
    async auto(tool: string, input: Record<string, unknown>): Promise<boolean> {
      for (const hook of hooks) {
        const out = await hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input });
        if (out.hookSpecificOutput?.permissionDecision === "deny") return false;
      }
      return true;
    },
  };
}

const textOf = (msg: SdkUserMessage) => msg.message.content.map((b) => (b.type === "text" ? b.text : "")).join("");

interface Turn {
  /** The prompt text of this message. */
  text: string;
  /** 0 for the first message of the session. */
  index: number;
  gate: ReturnType<typeof toolGate>;
  session: FakeSession;
}
type TurnFn = (t: Turn) => AsyncGenerator<SdkMessage>;

/** One warm Claude Code process: `startup()` made it, `query(input)` answers each pushed message with one turn. */
class FakeSession {
  closed = false;
  queried = false;
  prompts: string[] = [];
  gate: ReturnType<typeof toolGate>;
  constructor(
    readonly options: Record<string, unknown>,
    private readonly turn: TurnFn,
    /** A hung process: it takes the message and sends nothing at all, not even `system/init`. */
    private readonly silent = false,
  ) {
    this.gate = toolGate(options);
  }
  readonly warm: WarmQueryLike = {
    query: (input) => {
      this.queried = true;
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const self = this;
      const stream = (async function* (): AsyncGenerator<SdkMessage> {
        let index = 0;
        for await (const msg of input) {
          if (self.closed) return;
          const text = textOf(msg);
          self.prompts.push(text);
          if (self.silent) await new Promise(() => undefined);
          yield { type: "system", subtype: "init" };
          yield* self.turn({ text, index: index++, gate: self.gate, session: self });
        }
      })();
      return Object.assign(stream, { close: () => void (self.closed = true) });
    },
    close: () => void (this.closed = true),
  };
}

/** The default turn: edit src/App.tsx (through the gate), then answer. Cost is cumulative, as the SDK reports it. */
const editTurn =
  (dirOf: () => string): TurnFn =>
  async function* ({ index, gate }) {
    const input = { file_path: join(dirOf(), "src/App.tsx"), old_string: "a", new_string: "b" };
    yield { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input }] } };
    if (await gate.ask("Edit", input)) await writeFile(input.file_path, `// edit ${index + 1}\n`);
    yield {
      type: "result",
      subtype: "success",
      result: `Headline: Edit ${index + 1}\nDid edit ${index + 1}.`,
      usage: { input_tokens: 10, output_tokens: 5 },
      total_cost_usd: 0.01 * (index + 1),
    };
  };

function fakeSdk(turn: TurnFn = editTurn(() => dir), opts: { failStartup?: boolean; silent?: boolean } = {}) {
  const sessions: FakeSession[] = [];
  let startups = 0;
  const startup: StartupFn = async ({ options }) => {
    startups++;
    if (opts.failStartup) throw new Error("spawn claude ENOENT");
    const s = new FakeSession(options, turn, opts.silent);
    sessions.push(s);
    return s.warm;
  };
  return { startup, sessions, startups: () => startups };
}

/** A cold `query` stub that records its calls and edits src/App.tsx. */
function coldQuery(reply = "Headline: Cold edit\nDid it cold.") {
  const calls: Array<{ prompt: string; options: Record<string, unknown> }> = [];
  const query: QueryFn = ({ prompt, options }) =>
    (async function* (): AsyncGenerator<SdkMessage> {
      calls.push({ prompt: typeof prompt === "string" ? prompt : "(stream)", options });
      const gate = toolGate(options);
      const input = { file_path: join(dir, "src/App.tsx"), old_string: "a", new_string: "b" };
      yield { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input }] } };
      if (await gate.ask("Edit", input)) await writeFile(input.file_path, "// cold edit\n");
      yield { type: "result", subtype: "success", result: reply };
    })();
  return { query, calls };
}

const warmAgent = (sdk: ReturnType<typeof fakeSdk>, pool: WarmPool, extra: Record<string, unknown> = {}) =>
  new ClaudeAgent({ query: coldQuery().query, startup: sdk.startup, warm: true, pool, ...extra });
const settle = () => new Promise((r) => setTimeout(r, 5));

describe("ClaudeAgent scoped mode on the cold path (#1370)", () => {
  it("a one-element edit: read and edit tools only, the named files only, 6 turns", async () => {
    const { query, calls } = coldQuery();
    const result = await new ClaudeAgent({ query }).run(task(), { cwd: dir });
    expect(result).toMatchObject({ mode: "scoped", changedFiles: ["src/App.tsx"] });
    const { options, prompt } = calls[0]!;
    expect(options.maxTurns).toBe(6);
    expect(options.disallowedTools).toEqual(SCOPED_DISALLOWED_TOOLS);
    for (const t of ["Write", "Glob", "Grep", "LS", ...DISALLOWED_TOOLS]) expect(options.disallowedTools).toContain(t);
    for (const t of SCOPED_TOOLS) expect(options.disallowedTools).not.toContain(t);
    expect(options.permissionMode).toBe("default");
    expect(options.settingSources).toEqual(["project"]);
    expect(prompt).toContain("You may read and edit only this file: src/App.tsx.");

    const gate = toolGate(options);
    expect(gate.hooks).toHaveLength(1);
    // The named file: read and edit. Any other file, or any other tool: refused, even a read that would never ask.
    expect(await gate.auto("Read", { file_path: join(dir, "src/App.tsx") })).toBe(true);
    expect(await gate.ask("Edit", { file_path: "src/App.tsx" })).toBe(true);
    expect(await gate.auto("Read", { file_path: join(dir, "src/Button.tsx") })).toBe(false);
    expect(await gate.ask("Edit", { file_path: join(dir, "src/tokens.css") })).toBe(false);
    expect(await gate.ask("Write", { file_path: join(dir, "src/App.tsx") })).toBe(false);
    expect(await gate.auto("Grep", { pattern: "padding" })).toBe(false);
    expect(await gate.auto("TodoWrite", { todos: [] })).toBe(false);
    expect(await gate.ask("Bash", { command: "ls" })).toBe(false);
    expect(await gate.auto("Read", { file_path: "/etc/passwd" })).toBe(false);
  });

  it("everything else runs open, as before: 30 turns, the same tool list; its hook limits nothing (it only says what is about to be written, #1592)", async () => {
    const { query, calls } = coldQuery();
    const result = await new ClaudeAgent({ query }).run(openTask(), { cwd: dir });
    expect(result.mode).toBe("open");
    const { options, prompt } = calls[0]!;
    expect(options.maxTurns).toBe(30);
    expect(options.disallowedTools).toEqual(DISALLOWED_TOOLS);
    expect(toolGate(options).hooks).toHaveLength(1);
    expect(prompt).not.toContain("scoped edit");
    const gate = toolGate(options);
    expect(await gate.ask("Write", { file_path: join(dir, "src/New.tsx") })).toBe(true);
    expect(await gate.ask("Grep", { pattern: "x", path: dir })).toBe(true);
    expect(await gate.ask("Write", { file_path: join(dir, "..", "evil.ts") })).toBe(false);
  });

  it("checkToolUse with a scope: its tools on its files, still never outside the project", () => {
    const scope = { tools: SCOPED_TOOLS, files: ["src/App.tsx", "src/App.css"] };
    const check = (tool: string, input: Record<string, unknown>) => checkToolUse(tool, input, dir, undefined, scope);
    expect(check("Read", { file_path: "src/App.tsx" }).behavior).toBe("allow");
    expect(check("MultiEdit", { file_path: join(dir, "src/App.css") }).behavior).toBe("allow");
    const other = check("Edit", { file_path: "src/Button.tsx" });
    expect(other).toMatchObject({ behavior: "deny" });
    expect((other as { message: string }).message).toContain(`${WIDER_MARKER}: src/Button.tsx`);
    expect(check("Write", { file_path: "src/App.tsx" }).behavior).toBe("deny");
    expect(check("Read", {}).behavior).toBe("deny");
    expect((check("Read", { file_path: "../App.tsx" }) as { message: string }).message).toContain("outside the project");
  });

  it("asks for a wider search: the open retry gets the open limits and says why it runs", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const prompts: string[] = [];
    const query: QueryFn = ({ prompt, options }) =>
      (async function* (): AsyncGenerator<SdkMessage> {
        calls.push(options);
        prompts.push(prompt as string);
        const scoped = options.maxTurns === 6;
        yield { type: "result", subtype: "success", result: scoped ? `${WIDER_MARKER}: src/tokens.css` : "Headline: Roomier\nUsed the token.", total_cost_usd: 0.01 };
      })();
    const result = await new ClaudeAgent({ query }).run(task(), { cwd: dir });
    expect(calls.map((o) => o.maxTurns)).toEqual([6, 30]);
    expect(calls[1]!.disallowedTools).toEqual(DISALLOWED_TOOLS);
    expect(prompts[1]).toContain("could not finish (src/tokens.css)");
    expect(result).toMatchObject({ mode: "open", widened: true, headline: "Roomier" });
    expect(result.summary).toContain("Needed a wider search");
    expect(result.usage?.costUsd).toBeCloseTo(0.02);
  });

  it("refused a file outside its list and changed nothing: retried as the open task", async () => {
    let runs = 0;
    const query: QueryFn = ({ options }) =>
      (async function* (): AsyncGenerator<SdkMessage> {
        runs++;
        const gate = toolGate(options);
        const input = { file_path: join(dir, "src/tokens.css"), old_string: "a", new_string: "b" };
        yield { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input }] } };
        const allowed = await gate.ask("Edit", input);
        yield { type: "result", subtype: "success", result: allowed ? "Headline: Token\nChanged the token." : "I could not edit the tokens file." };
      })();
    const result = await new ClaudeAgent({ query }).run(task(), { cwd: dir });
    expect(runs).toBe(2);
    expect(result).toMatchObject({ mode: "open", widened: true, changedFiles: ["src/tokens.css"], headline: "Token" });
  });
});

describe("the warm Claude agent (#1371)", () => {
  it("starts on prepare() (a selection) without a prompt, with the cold path's security options, once", async () => {
    const sdk = fakeSdk();
    const pool = new WarmPool();
    const agent = warmAgent(sdk, pool);
    agent.prepare({ cwd: dir });
    agent.prepare({ cwd: dir });
    await settle();
    expect(sdk.startups()).toBe(1);
    const s = sdk.sessions[0]!;
    expect(s.queried).toBe(false); // no prompt, so no model call
    expect(s.options).toMatchObject({ cwd: dir, permissionMode: "default", disallowedTools: DISALLOWED_TOOLS, settingSources: ["project"] });
    expect(typeof s.options.canUseTool).toBe("function");
    // The SDK's maxTurns is one number for the whole session: the turn limit is counted per edit instead.
    expect(s.options.maxTurns).toBeUndefined();
    // With no edit running, nothing may run.
    expect(await s.gate.ask("Edit", { file_path: join(dir, "src/App.tsx") })).toBe(false);
    expect(await s.gate.auto("Read", { file_path: join(dir, "src/App.tsx") })).toBe(false);
    pool.closeAll();
    expect(s.closed).toBe(true);
  });

  it("is off unless asked for, and needs the SDK's startup next to an injected query", async () => {
    const sdk = fakeSdk();
    const pool = new WarmPool();
    new ClaudeAgent({ query: coldQuery().query, startup: sdk.startup, pool }).prepare({ cwd: dir });
    new ClaudeAgent({ query: coldQuery().query, warm: true, pool }).prepare({ cwd: dir });
    await settle();
    expect(sdk.startups()).toBe(0);
    expect(pool.size).toBe(0);
  });

  it("the first edit primes the session; the next one only adds its element, in the same process", async () => {
    const sdk = fakeSdk();
    const pool = new WarmPool();
    const agent = warmAgent(sdk, pool);
    agent.prepare({ cwd: dir, primer: () => ({ components: [{ name: "Button", file: "src/Button.tsx", line: 1 }], componentsTotal: 1 }) });
    const first = await agent.run(task(), { cwd: dir });
    const second = await agent.run(task({ prompt: "now make it bold" }), { cwd: dir });
    expect(sdk.startups()).toBe(1);
    expect(first).toMatchObject({ warm: true, mode: "scoped", headline: "Edit 1", changedFiles: ["src/App.tsx"] });
    expect(second).toMatchObject({ warm: true, mode: "scoped", headline: "Edit 2" });
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toBe("// edit 2\n");

    const [p1, p2] = sdk.sessions[0]!.prompts as [string, string];
    // Primed once: the standing instructions, the tokens, the shared components.
    expect(p1).toContain("You are editing a React app on behalf of a designer using Inspa.");
    expect(p1).toContain("Design tokens:\n- --space-3: 12px (src/tokens.css)");
    expect(p1).toContain("- Button (src/Button.tsx:1)");
    expect(p1).toContain("More requests from the designer follow in this conversation");
    // The next edit only adds the request and its element.
    expect(p2.startsWith("Next request in this design session.")).toBe(true);
    expect(p2).toContain("Designer's request: now make it bold");
    expect(p2).toContain("Selected element: <App> src/App.tsx:7");
    expect(p2).not.toContain("Design tokens:");
    expect(p2).not.toContain("You are editing a React app");
    expect(p2).not.toContain("- Button (src/Button.tsx:1)");
    expect(p2.length).toBeLessThan(p1.length);
    // Each message still carries its own scoped limits.
    expect(p2).toContain("You may read and edit only this file: src/App.tsx.");
    pool.closeAll();
  });

  it("lists the tokens again only when they changed since the session was primed", async () => {
    const sdk = fakeSdk();
    const pool = new WarmPool();
    const agent = warmAgent(sdk, pool);
    agent.prepare({ cwd: dir });
    await agent.run(task(), { cwd: dir });
    await agent.run(task({}, [...TOKENS, { name: "--space-4", value: "16px" }]), { cwd: dir });
    await agent.run(task({}, [...TOKENS, { name: "--space-4", value: "16px" }]), { cwd: dir });
    const [, p2, p3] = sdk.sessions[0]!.prompts as [string, string, string];
    expect(p2).toContain("The design tokens changed since they were first listed");
    expect(p2).toContain("- --space-4: 16px");
    expect(p3).not.toContain("Design tokens:");
    pool.closeAll();
  });

  it("a follow-up to a run this conversation carried out continues it: the parent is not resent as history (#197)", async () => {
    const sdk = fakeSdk();
    const pool = new WarmPool();
    const agent = warmAgent(sdk, pool);
    agent.prepare({ cwd: dir });
    await agent.run(task({ prompt: "make the header calmer" }), { cwd: dir, runId: "run-a" });
    expect(pool.ran(dir, "run-a")).toBe(true);
    expect(pool.ran(dir, "run-z")).toBe(false);
    const history = [{ prompt: "make the header calmer", src: "src/App.tsx:7", files: ["src/App.tsx"], summary: "Softer header colour" }];
    await agent.run(task({ prompt: "tighter", followsRun: "run-a", history }), { cwd: dir, runId: "run-b" });
    // A follow-up to a run this session did not carry out gets the parent as history, in the same conversation.
    await agent.run(task({ prompt: "now the footer too", followsRun: "run-z", history }), { cwd: dir, runId: "run-c" });
    expect(sdk.startups()).toBe(1);
    const [, p2, p3] = sdk.sessions[0]!.prompts as [string, string, string];
    expect(p2.startsWith("Next request in this design session.")).toBe(true);
    expect(p2).toContain("Designer's request: tighter");
    expect(p2).not.toContain("Earlier in this design session");
    expect(p2).not.toContain("Softer header colour");
    expect(p2).not.toContain("Design tokens:"); // unchanged tokens are not resent either
    expect(p3).toContain("Earlier in this design session");
    expect(p3).toContain('1. "make the header calmer" on src/App.tsx:7');
    expect(p3).toContain("Result: Softer header colour");
    expect(pool.ran(dir, "run-b")).toBe(true);
    pool.closeAll();
    expect(pool.ran(dir, "run-a")).toBe(false);
  });

  it("a follow-up on a fresh warm session (the parent's one is gone) carries the parent's prompt and step summary (#197)", async () => {
    const sdk = fakeSdk();
    const pool = new WarmPool();
    const agent = warmAgent(sdk, pool);
    agent.prepare({ cwd: dir });
    const history = [{ prompt: "make the header calmer", src: "src/App.tsx:7", files: ["src/App.tsx"], summary: "Softer header colour" }];
    await agent.run(task({ prompt: "tighter", followsRun: "run-a", history }), { cwd: dir, runId: "run-b" });
    const [p1] = sdk.sessions[0]!.prompts as [string];
    expect(p1).toContain("Designer's request: tighter");
    expect(p1).toContain('1. "make the header calmer" on src/App.tsx:7');
    expect(p1).toContain("Result: Softer header colour");
    pool.closeAll();
  });

  it("holds the same allow-list and path guard on every message, and the scoped limits per edit", async () => {
    const seen: boolean[][] = [];
    const sdk = fakeSdk(async function* ({ gate }) {
      seen.push([
        await gate.ask("Edit", { file_path: join(dir, "src/App.tsx") }),
        await gate.auto("Read", { file_path: join(dir, "src/Button.tsx") }),
        await gate.ask("Write", { file_path: join(dir, "src/New.tsx") }),
        await gate.ask("Write", { file_path: join(dir, "..", "evil.ts") }),
        await gate.ask("Bash", { command: "ls" }),
        await gate.auto("Read", { file_path: "/etc/passwd" }) && (await gate.ask("Read", { file_path: "/etc/passwd" })),
      ]);
      yield { type: "result", subtype: "success", result: "Headline: ok\nok." };
    });
    const pool = new WarmPool();
    const agent = warmAgent(sdk, pool);
    agent.prepare({ cwd: dir });
    await agent.run(task(), { cwd: dir }); // scoped
    await agent.run(openTask(), { cwd: dir }); // open
    await agent.run(task(), { cwd: dir }); // scoped again
    const scoped = [true, false, false, false, false, false];
    const open = [true, true, true, false, false, false];
    expect(seen).toEqual([scoped, open, scoped]);
    // Between edits nothing may run.
    expect(await sdk.sessions[0]!.gate.ask("Edit", { file_path: join(dir, "src/App.tsx") })).toBe(false);
    pool.closeAll();
  });

  it("counts the turn limit per edit: a scoped run that loops is stopped at 6 and retried as the open task", async () => {
    const sdk = fakeSdk(async function* ({ text }) {
      if (text.includes("This is a scoped edit")) {
        for (let i = 0; i < 20; i++) yield { type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: join(dir, "src/App.tsx") } }] } };
      }
      yield { type: "result", subtype: "success", result: "Headline: unreachable\nNever." };
    });
    const pool = new WarmPool();
    const cold = coldQuery();
    const agent = new ClaudeAgent({ query: cold.query, startup: sdk.startup, warm: true, pool });
    agent.prepare({ cwd: dir });
    const result = await agent.run(task(), { cwd: dir });
    // The looping session was shut down; the open retry ran cold.
    expect(sdk.sessions[0]!.closed).toBe(true);
    expect(cold.calls).toHaveLength(1);
    expect(cold.calls[0]!.options.maxTurns).toBe(30);
    expect(cold.calls[0]!.prompt).toContain("could not finish (it hit the limit of 6 turns)");
    expect(result).toMatchObject({ mode: "open", widened: true, headline: "Cold edit" });
    expect(result.warm).toBeUndefined();
  });

  it("falls back to the cold path when the process cannot start: the designer sees no error", async () => {
    const sdk = fakeSdk(undefined, { failStartup: true });
    const pool = new WarmPool();
    const cold = coldQuery();
    const agent = new ClaudeAgent({ query: cold.query, startup: sdk.startup, warm: true, pool });
    agent.prepare({ cwd: dir });
    const events: AgentEvent[] = [];
    const result = await agent.run(task(), { cwd: dir, onEvent: (e) => events.push(e) });
    expect(result).toMatchObject({ headline: "Cold edit", mode: "scoped", changedFiles: ["src/App.tsx"] });
    expect(result.warm).toBeUndefined();
    expect(cold.calls).toHaveLength(1);
    expect(pool.size).toBe(0);
    expect(events.some((e) => /error|fail/i.test(e.message))).toBe(false);
  });

  it("falls back to the cold path when the warm run fails before writing, and closes that session", async () => {
    const sdk = fakeSdk(async function* () {
      yield { type: "assistant", message: { content: [{ type: "text", text: "Looking" }] } };
      throw new Error("the warm process died");
    });
    const pool = new WarmPool();
    const cold = coldQuery();
    const agent = new ClaudeAgent({ query: cold.query, startup: sdk.startup, warm: true, pool });
    agent.prepare({ cwd: dir });
    const events: AgentEvent[] = [];
    const result = await agent.run(task(), { cwd: dir, onEvent: (e) => events.push(e) });
    expect(result).toMatchObject({ headline: "Cold edit", changedFiles: ["src/App.tsx"] });
    expect(cold.calls).toHaveLength(1);
    expect(cold.calls[0]!.prompt).toContain("You are editing a React app"); // the full, cold prompt
    expect(sdk.sessions[0]!.closed).toBe(true);
    expect(pool.size).toBe(0);
    expect(events.map((e) => e.message)).toContain("Claude: starting a fresh agent for this edit");
    expect(events.some((e) => /died|error/i.test(e.message))).toBe(false);
  });

  it("also falls back on a failed result, and on a warm agent that never says anything", async () => {
    const failing: TurnFn = async function* () {
      yield { type: "result", subtype: "error_during_execution", errors: ["session broke"] };
    };
    for (const sdk of [fakeSdk(failing), fakeSdk(undefined, { silent: true })]) {
      const pool = new WarmPool();
      const cold = coldQuery();
      const agent = new ClaudeAgent({ query: cold.query, startup: sdk.startup, warm: true, pool, warmFirstMessageMs: 40 });
      agent.prepare({ cwd: dir });
      const result = await agent.run(task(), { cwd: dir });
      expect(result.headline).toBe("Cold edit");
      expect(cold.calls).toHaveLength(1);
      expect(sdk.sessions[0]!.closed).toBe(true);
      expect(pool.size).toBe(0);
    }
  });

  it("does not run the edit again when the warm run failed after it wrote a file", async () => {
    const sdk = fakeSdk(async function* ({ gate }) {
      const input = { file_path: join(dir, "src/App.tsx"), old_string: "a", new_string: "b" };
      if (await gate.ask("Edit", input)) await writeFile(input.file_path, "// half done\n");
      yield { type: "result", subtype: "error_during_execution", errors: ["connection lost"] };
    });
    const pool = new WarmPool();
    const cold = coldQuery();
    const agent = new ClaudeAgent({ query: cold.query, startup: sdk.startup, warm: true, pool });
    agent.prepare({ cwd: dir });
    await expect(agent.run(task(), { cwd: dir })).rejects.toThrow(/Claude run failed \(error_during_execution\): connection lost/);
    expect(cold.calls).toHaveLength(0);
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toBe("// half done\n");
    expect(sdk.sessions[0]!.closed).toBe(true);
  });

  it("Stop: the run rejects with AbortError, the process is shut down, and a write still in flight is refused", async () => {
    const controller = new AbortController();
    let late: boolean | undefined;
    const sdk = fakeSdk(async function* ({ gate }) {
      yield { type: "assistant", message: { content: [{ type: "text", text: "Working" }] } };
      controller.abort();
      late = await gate.ask("Edit", { file_path: join(dir, "src/App.tsx") });
      await new Promise(() => undefined);
    });
    const pool = new WarmPool();
    const cold = coldQuery();
    const agent = new ClaudeAgent({ query: cold.query, startup: sdk.startup, warm: true, pool });
    agent.prepare({ cwd: dir });
    await expect(agent.run(task(), { cwd: dir, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    await settle();
    expect(late).toBe(false);
    expect(sdk.sessions[0]!.closed).toBe(true);
    expect(cold.calls).toHaveLength(0);
    expect(pool.size).toBe(0);
  });

  it("shuts down when idle, and starts again on the next selection", async () => {
    const sdk = fakeSdk();
    const pool = new WarmPool();
    const agent = warmAgent(sdk, pool, { warmIdleMs: 40 });
    agent.prepare({ cwd: dir });
    await agent.run(task(), { cwd: dir });
    expect(sdk.sessions[0]!.closed).toBe(false);
    await new Promise((r) => setTimeout(r, 120));
    expect(sdk.sessions[0]!.closed).toBe(true);
    expect(pool.size).toBe(0);
    agent.prepare({ cwd: dir });
    await settle();
    expect(sdk.startups()).toBe(2);
    pool.closeAll();
  });

  it("a selection made while an edit runs leaves that edit's session alone", async () => {
    let release!: () => void;
    const gateOpen = new Promise<void>((r) => (release = r));
    const sdk = fakeSdk(async function* () {
      await gateOpen;
      yield { type: "result", subtype: "success", result: "Headline: Done\nDone." };
    });
    const pool = new WarmPool();
    const agent = warmAgent(sdk, pool);
    agent.prepare({ cwd: dir });
    const running = agent.run(task(), { cwd: dir });
    await settle();
    agent.prepare({ cwd: dir });
    await settle();
    expect(sdk.startups()).toBe(1);
    expect(sdk.sessions[0]!.closed).toBe(false);
    release();
    expect((await running).headline).toBe("Done");
    pool.closeAll();
  });

  it("options and Figma MCP builds still run cold, and another folder (an option's worktree) never uses the session", async () => {
    const sdk = fakeSdk();
    const pool = new WarmPool();
    const cold = coldQuery();
    const agent = new ClaudeAgent({ query: cold.query, startup: sdk.startup, warm: true, pool });
    agent.prepare({ cwd: dir });
    await settle();
    const option = await agent.run(task({ variant: 0, variantCount: 3 }), { cwd: dir });
    const figma = await agent.run(task({ figma: { url: "https://www.figma.com/design/k/x", fileKey: "k", mcp: { server: "figma", config: { type: "http", url: "http://127.0.0.1:3845/mcp" } } } }), { cwd: dir });
    const other = await mkdtemp(join(tmpdir(), "inspa-claude-worktree-"));
    try {
      await cp(FIXTURE, other, { recursive: true });
      const elsewhere = await new ClaudeAgent({ query: coldQuery().query, startup: sdk.startup, warm: true, pool }).run(task(), { cwd: other });
      expect(elsewhere.warm).toBeUndefined();
    } finally {
      await rm(other, { recursive: true, force: true });
    }
    expect(option.warm).toBeUndefined();
    expect(figma.warm).toBeUndefined();
    expect(cold.calls).toHaveLength(2);
    expect(sdk.sessions[0]!.queried).toBe(false);
    expect(sdk.startups()).toBe(1);
    pool.closeAll();
  });

  it("reports each edit's own cost (the SDK's total is cumulative over the session)", async () => {
    const sdk = fakeSdk();
    const pool = new WarmPool();
    const agent = warmAgent(sdk, pool);
    agent.prepare({ cwd: dir });
    const a = await agent.run(task(), { cwd: dir });
    const b = await agent.run(task(), { cwd: dir });
    expect(a.usage).toMatchObject({ provider: "claude", inputTokens: 10, outputTokens: 5 });
    expect(a.usage!.costUsd).toBeCloseTo(0.01);
    expect(b.usage!.costUsd).toBeCloseTo(0.01);
    pool.closeAll();
  });

  it("a session on another model is replaced, and one that served its share of edits is retired", async () => {
    const sdk = fakeSdk();
    const pool = new WarmPool();
    warmAgent(sdk, pool, { model: "haiku" }).prepare({ cwd: dir });
    await settle();
    const sonnet = warmAgent(sdk, pool, { model: "sonnet" });
    // The session is on haiku: this edit runs cold and that session is closed.
    expect((await sonnet.run(task(), { cwd: dir })).warm).toBeUndefined();
    expect(sdk.sessions[0]!.closed).toBe(true);
    sonnet.prepare({ cwd: dir });
    await settle();
    expect(sdk.sessions[1]!.options.model).toBe("sonnet");
    for (let i = 0; i < MAX_WARM_EDITS; i++) expect((await sonnet.run(task(), { cwd: dir })).warm).toBe(true);
    expect(sdk.sessions[1]!.closed).toBe(true);
    expect(pool.size).toBe(0);
  });

  it("getAgent keeps it off unless INSPA_WARM_AGENT=1, and then only for the edit role", () => {
    const warmOf = (a: unknown) => (a as { options: { warm?: boolean } }).options.warm;
    const before = process.env.INSPA_WARM_AGENT;
    try {
      delete process.env.INSPA_WARM_AGENT;
      expect(warmOf(getAgent("claude", { warm: true }))).toBeUndefined();
      process.env.INSPA_WARM_AGENT = "0";
      expect(warmOf(getAgent("claude", { warm: true }))).toBeUndefined();
      process.env.INSPA_WARM_AGENT = "1";
      expect(warmOf(getAgent("claude", { warm: true }))).toBe(true);
      expect(warmOf(getAgent("claude"))).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env.INSPA_WARM_AGENT;
      else process.env.INSPA_WARM_AGENT = before;
    }
  });
});
