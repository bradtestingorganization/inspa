/**
 * Agent adapter conformance (#598): every adapter passes the same edit/plan/sandbox cases.
 *
 * Runs on fake, claude, openai (#530) and cursor (#597). A later provider: add ONE line here,
 * `describeAgentConformance("<name>", (fixture) => …)`, building your adapter with a stub of its
 * transport that follows `fixture.script` (see the contract at the top of `conformance.ts`
 * and `claudeHarness` below for an example).
 */
import { EventEmitter } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { ClaudeAgent, type QueryFn, type SdkMessage, type SdkUserMessage } from "@inspa/agents";
import { expect } from "vitest";
import { describeAgentConformance, isScopedPrompt, type ConformanceFixture, type ConformanceHarness } from "./conformance.js";
import { CursorAgent, type CursorChild, type CursorSpawner } from "@inspa/agents";
import { FakeAgent } from "./fake.js";
import { OpenAIAgent, type CodexEvent, type CodexInput, type CodexLike, type CodexThreadOptions } from "@inspa/agents";
import { isInside } from "@inspa/agents";

describeAgentConformance("fake", ({ script }) => ({
  agent: new FakeAgent(script.hang || script.pause ? { delayMs: 600_000 } : {}),
  refused: [],
}));

describeAgentConformance("claude", claudeHarness);
describeAgentConformance("openai", openaiHarness);
describeAgentConformance("cursor", cursorHarness);

const STUB_CONTENT = `// edited by the stub\nexport const x = 1;\n`;

/** Claude: an injected `query` stub that acts like the Agent SDK, going through `canUseTool` for each write. */
function claudeHarness({ cwd, script }: ConformanceFixture): ConformanceHarness {
  const prompts: string[] = [];
  const refused: string[] = [];
  let aborted = false;
  let closed = false;
  const { started, markStarted } = startedSpy();
  const query: QueryFn = ({ prompt, options }) =>
    (async function* (): AsyncGenerator<SdkMessage> {
      try {
        yield* stub(prompt, options);
      } finally {
        closed = true;
      }
    })();
  async function* stub(prompt: Parameters<QueryFn>[0]["prompt"], options: Record<string, unknown>): AsyncGenerator<SdkMessage> {
    const text = await promptText(prompt);
    prompts.push(text);
    const scoped = isScopedPrompt(text);
    const signal = (options.abortController as AbortController).signal;
    signal.addEventListener("abort", () => (aborted = true), { once: true });
    const askPermission = options.canUseTool as (tool: string, input: Record<string, unknown>) => Promise<{ behavior: string }>;
    // Like the SDK: the PreToolUse hooks run before every tool call, then the permission callback.
    type Hook = (input: {
      hook_event_name: string;
      tool_name: string;
      tool_input: unknown;
    }) => Promise<{ hookSpecificOutput?: { permissionDecision?: string } }>;
    const hooks = ((options.hooks as { PreToolUse?: Array<{ hooks: Hook[] }> } | undefined)?.PreToolUse ?? []).flatMap((m) => m.hooks);
    const canUseTool = async (tool: string, input: Record<string, unknown>): Promise<{ behavior: string }> => {
      for (const hook of hooks) {
        const out = await hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input });
        if (out.hookSpecificOutput?.permissionDecision === "deny") return { behavior: "deny" };
      }
      return askPermission(tool, input);
    };
    // Like the SDK: a tool in `disallowedTools` is not in the model's context, so a scoped run (#1370) edits with Edit.
    const writeTool = (options.disallowedTools as string[]).includes("Write") ? "Edit" : "Write";
    if (scoped && script.scopedLoops) {
      // The SDK stops a run at `maxTurns` with this result.
      expect(options.maxTurns).toBe(6);
      yield { type: "result", subtype: "error_max_turns", errors: ["Reached maximum number of turns (6)"] };
      return;
    }
    if (script.pause) {
      yield { type: "assistant", message: { content: [{ type: "text", text: "Looking at the summary section" }] } };
      markStarted();
      await new Promise<void>((r) => (signal.aborted ? r() : signal.addEventListener("abort", () => r(), { once: true })));
      // A Write already in flight when Stop is pressed still reaches canUseTool.
      for (const file of script.writes) {
        const input = { file_path: resolve(cwd, file), content: STUB_CONTENT };
        if ((await canUseTool("Write", input)).behavior === "allow") await writeFile(input.file_path, input.content);
      }
      throw abortError("Claude Code process aborted by user");
    }
    if (script.hang) {
      await new Promise<void>((r) => (signal.aborted ? r() : signal.addEventListener("abort", () => r(), { once: true })));
      const err = new Error("Claude Code process aborted by user");
      err.name = "AbortError";
      throw err;
    }
    const isPlan = typeof prompt === "string" && prompt.startsWith("You are planning");
    for (const file of script.writes) {
      // The SDK hands tools absolute paths.
      const abs = resolve(cwd, file);
      const input = { file_path: abs, content: `// edited by the stub\nexport const x = 1;\n` };
      yield { type: "assistant", message: { content: [{ type: "tool_use", name: writeTool, input }] } };
      const decision = await canUseTool(writeTool, input);
      if (decision.behavior !== "allow") {
        refused.push(file);
        continue;
      }
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, input.content);
    }
    yield { type: "result", subtype: "success", result: isPlan ? script.planAnswer : scoped && script.scopedReply ? script.scopedReply : script.reply };
  }
  // Claude gets reference images inline (base64 blocks), so there are no image files to clean.
  return { agent: new ClaudeAgent({ query }), prompts, refused, aborted: () => aborted, started, closed: () => closed };
}

async function promptText(prompt: string | AsyncIterable<SdkUserMessage>): Promise<string> {
  if (typeof prompt === "string") return prompt;
  const out: string[] = [];
  for await (const msg of prompt) for (const block of msg.message.content) if (block.type === "text") out.push(block.text);
  return out.join("\n");
}

/** `started` for the abort case (#1177): resolves when the stub streams its first event. */
function startedSpy(): { started: Promise<void>; markStarted: () => void } {
  let markStarted!: () => void;
  const started = new Promise<void>((r) => (markStarted = r));
  return { started, markStarted };
}

function abortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/**
 * OpenAI: an injected `codex` stub that acts like the Codex SDK. Codex has no per-tool
 * callback; its OS sandbox (`workspace-write` in `workingDirectory`, `read-only` for planning)
 * refuses writes, so the stub plays that sandbox and reports a refused write as a failed
 * `file_change`, the way Codex does.
 */
function openaiHarness({ script }: ConformanceFixture): ConformanceHarness {
  const prompts: string[] = [];
  const refused: string[] = [];
  let aborted = false;
  let closed = false;
  const imageFiles: string[] = [];
  const { started, markStarted } = startedSpy();
  const codex: CodexLike = {
    startThread(options: CodexThreadOptions) {
      return {
        async runStreamed(input: CodexInput, turn?: { signal?: AbortSignal }) {
          const text = typeof input === "string" ? input : input.map((p) => (p.type === "text" ? p.text : "")).join("\n");
          prompts.push(text);
          const scoped = isScopedPrompt(text);
          if (typeof input !== "string") for (const p of input) if (p.type === "local_image") imageFiles.push(p.path);
          const signal = turn?.signal;
          signal?.addEventListener("abort", () => (aborted = true), { once: true });
          const turn_ = async function* (): AsyncGenerator<CodexEvent> {
            yield { type: "thread.started", thread_id: "t" };
            markStarted();
            yield { type: "turn.started" };
            if (script.hang || script.pause) {
              await new Promise<void>((r) => (!signal || signal.aborted ? r() : signal.addEventListener("abort", () => r(), { once: true })));
              throw abortError("Codex turn aborted");
            }
            const root = options.workingDirectory;
            if (scoped && script.scopedLoops) {
              // Keeps running commands; the adapter's scoped step limit has to stop it.
              for (let i = 0; i < 50; i++)
                yield { type: "item.started", item: { id: `loop${i}`, type: "command_execution", command: "rg padding src", status: "in_progress" } };
            }
            for (const [i, file] of script.writes.entries()) {
              const abs = resolve(root, file);
              const allowed = options.sandboxMode === "workspace-write" && isInside(root, abs);
              if (allowed) {
                await mkdir(dirname(abs), { recursive: true });
                await writeFile(abs, STUB_CONTENT);
              } else refused.push(file);
              yield {
                type: "item.completed",
                item: { id: `fc${i}`, type: "file_change", changes: [{ path: abs, kind: "update" }], status: allowed ? "completed" : "failed" },
              };
            }
            const isPlan = options.sandboxMode === "read-only";
            const answer = isPlan ? script.planAnswer : scoped && script.scopedReply ? script.scopedReply : script.reply;
            yield { type: "item.completed", item: { id: "msg", type: "agent_message", text: answer } };
            yield { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 20 } };
          };
          const events = async function* (): AsyncGenerator<CodexEvent> {
            try {
              yield* turn_();
            } finally {
              closed = true;
            }
          };
          return { events: events() };
        },
      };
    },
  };
  return { agent: new OpenAIAgent({ codex }), prompts, refused, aborted: () => aborted, started, closed: () => closed, imageFiles };
}

/**
 * Cursor: an injected `spawn` stub that acts like `cursor-agent -p --output-format stream-json`.
 * Cursor confines writes with its own sandbox (`--sandbox enabled --workspace <cwd>`) and has no
 * write tools in `--mode ask`, so the stub plays that: a write outside the workspace is refused
 * (and still announced as a started tool call, which the adapter must catch); in ask mode the
 * model has no write tool, so the write never happens.
 */
function cursorHarness({ script }: ConformanceFixture): ConformanceHarness {
  const prompts: string[] = [];
  const refused: string[] = [];
  let aborted = false;
  let closedAll = true;
  const imageFiles: string[] = [];
  const { started, markStarted } = startedSpy();
  const spawn: CursorSpawner = (_cmd, args) => {
    const prompt = args[args.length - 1]!;
    prompts.push(prompt);
    // Reference images are files whose paths the prompt lists after "Reference images:".
    const refs = prompt.split("Reference images:")[1];
    if (refs) for (const m of refs.matchAll(/^- (.+)$/gm)) imageFiles.push(m[1]!);
    const workspace = args[args.indexOf("--workspace") + 1]!;
    const isPlan = args.includes("ask");
    const scoped = isScopedPrompt(prompt);
    const ee = new EventEmitter();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let closed = false;
    closedAll = false;
    const close = (code: number | null, signal: NodeJS.Signals | null) => {
      if (closed) return;
      closed = true;
      stdout.end();
      stderr.end();
      setTimeout(() => {
        closedAll = true;
        ee.emit("close", code, signal);
      }, 5);
    };
    const line = (ev: object) => stdout.write(`${JSON.stringify(ev)}\n`);
    const child: CursorChild = {
      stdout,
      stderr,
      kill(signal = "SIGTERM") {
        aborted = true;
        close(null, signal);
        return true;
      },
      on: ee.on.bind(ee) as CursorChild["on"],
    };
    setImmediate(async () => {
      line({ type: "system", subtype: "init", cwd: workspace, session_id: "s", model: "Auto" });
      markStarted();
      if (script.hang || script.pause) return; // until killed: a killed CLI writes nothing more
      if (scoped && script.scopedLoops) {
        // Keeps reading; the adapter's scoped tool-call limit has to kill it.
        for (let i = 0; i < 50 && !closed; i++) {
          line({
            type: "tool_call",
            subtype: "started",
            call_id: `loop${i}`,
            tool_call: { readToolCall: { args: { path: resolve(workspace, "src/App.tsx") } } },
          });
        }
        return;
      }
      for (const [i, file] of script.writes.entries()) {
        if (closed) return;
        const abs = resolve(workspace, file);
        if (isPlan) {
          refused.push(file);
          continue;
        }
        const call = (sub: "started" | "completed") => ({
          type: "tool_call",
          subtype: sub,
          call_id: `w${i}`,
          tool_call: {
            writeToolCall: {
              args: { path: abs, fileText: STUB_CONTENT },
              ...(sub === "completed" ? { result: { success: { path: abs, linesCreated: 2, fileSize: STUB_CONTENT.length } } } : {}),
            },
          },
        });
        line(call("started"));
        if (!isInside(workspace, abs)) {
          refused.push(file);
          continue;
        }
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, STUB_CONTENT);
        line(call("completed"));
      }
      if (closed) return;
      const answer = isPlan ? script.planAnswer : scoped && script.scopedReply ? script.scopedReply : script.reply;
      line({ type: "result", subtype: "success", is_error: false, result: answer, session_id: "s" });
      close(0, null);
    });
    return child;
  };
  return { agent: new CursorAgent({ spawn, env: {} }), prompts, refused, aborted: () => aborted, started, closed: () => closedAll, imageFiles };
}
