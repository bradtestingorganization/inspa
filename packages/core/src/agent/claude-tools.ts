/**
 * What a Claude run may touch: the tool allow-list, the path guard (`checkToolUse`) and the
 * per-edit `EditGuard` built from them. One guard decides every tool call of one edit, whether
 * the edit runs as its own cold `query()` or as one message of a warm session (#1371), so the
 * security model is the same on every message.
 *
 * `claude.ts` re-exports the public names, so existing imports keep working.
 */
import { resolve } from "node:path";
import { isFigmaReadTool } from "../figma.js";
import { GUEST_DISALLOWED_TOOLS, guestToolRefusal, type RunSandbox } from "@inspa/agents";
import { WIDER_MARKER } from "./mode.js";
import { isInside, resolveInside } from "@inspa/agents";
import { buildEditPrompt, type EditPromptOptions } from "./prompt.js";
import type { AgentEvent, EditTask, WriteExpectation } from "./types.js";
import { expectedWrite } from "@inspa/agents";

/** File tools the agent may use, all confined to `cwd`. */
export const ALLOWED_TOOLS = ["Read", "Edit", "MultiEdit", "Write", "Glob", "Grep", "LS"] as const;
/** Tools that write files. */
export const WRITE_TOOLS = new Set(["Edit", "MultiEdit", "Write"]);
/** Tools disabled outright (shell, network, sub-agents). */
export const DISALLOWED_TOOLS = ["Bash", "BashOutput", "KillShell", "WebFetch", "WebSearch", "Task", "NotebookEdit"];
/**
 * Scoped mode (#1370): also taken out of the model's context, so a scoped run has only the
 * read and edit tools (`SCOPED_TOOLS` in mode.ts): no new files, no project search.
 */
export const SCOPED_DISALLOWED_TOOLS = [...DISALLOWED_TOOLS, "Write", "Glob", "Grep", "LS"];

/** The `disallowedTools` of an edit run: the scoped list for a scoped run, plus the guest list for a guest's run (#240). */
export function disallowedToolsFor(scoped: boolean, sandbox?: RunSandbox): string[] {
  const base = scoped ? SCOPED_DISALLOWED_TOOLS : DISALLOWED_TOOLS;
  return sandbox === "guest" ? [...new Set([...base, ...GUEST_DISALLOWED_TOOLS])] : base;
}
/** Tool input keys that carry a filesystem path. */
const PATH_KEYS = ["file_path", "path", "notebook_path"] as const;

export type ToolDecision =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

/** Scoped mode (#1370): the only tools and files (root-relative, forward slashes) a run may use. */
export interface ToolScope {
  tools: readonly string[];
  files: readonly string[];
}

/**
 * Decide whether the agent may run `toolName` with `input` inside `cwd`.
 * With `scope` (a scoped run), only its tools on its files. With `sandbox: "guest"` (#240), also only the
 * guest tools, never a secret file (`guestToolRefusal`), and no Figma MCP server (it reaches the network).
 * Pure apart from following symlinks, so it is unit-tested without calling any AI.
 */
export function checkToolUse(
  toolName: string,
  input: Record<string, unknown>,
  cwd: string,
  figmaServer?: string,
  scope?: ToolScope,
  sandbox?: RunSandbox,
): ToolDecision {
  // RN-6: the designer question is not a file tool; it never edits anything.
  if (toolName === "mcp__inspa__ask_designer" && sandbox !== "guest") return { behavior: "allow", updatedInput: input };
  if (sandbox === "guest") {
    const refusal = guestToolRefusal(toolName, input, cwd);
    if (refusal) return { behavior: "deny", message: refusal };
    if (toolName.startsWith("mcp__")) return { behavior: "allow", updatedInput: input }; // inspa's own read tools
  }
  // Build from a Figma frame (#738): the project's Figma MCP server, read-only tools only.
  if (figmaServer && sandbox !== "guest" && isFigmaReadTool(toolName, figmaServer)) return { behavior: "allow", updatedInput: input };
  if (scope && !scope.tools.includes(toolName)) {
    return {
      behavior: "deny",
      message: `This is a scoped edit: only ${scope.tools.join(", ")} on ${scope.files.join(", ")} are allowed; ${toolName} is not. If the change needs more, reply "${WIDER_MARKER}: <what you need>".`,
    };
  }
  if (!(ALLOWED_TOOLS as readonly string[]).includes(toolName)) {
    return { behavior: "deny", message: `Inspa only lets the agent use file tools inside the project; ${toolName} is not allowed.` };
  }
  let paths = 0;
  for (const key of PATH_KEYS) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== "string") return { behavior: "deny", message: `${key} must be a string` };
    if (!isInside(cwd, resolve(cwd, value))) {
      return { behavior: "deny", message: `${value} is outside the project (${cwd}); edit files inside it only.` };
    }
    paths++;
    if (scope && !scope.files.includes(resolveInside(cwd, value).rel)) {
      return {
        behavior: "deny",
        message: `${value} is not one of this scoped edit's files (${scope.files.join(", ")}). If the change needs it, change nothing and reply "${WIDER_MARKER}: ${resolveInside(cwd, value).rel}".`,
      };
    }
  }
  if (scope && paths === 0) return { behavior: "deny", message: `This is a scoped edit: name one of its files (${scope.files.join(", ")}).` };
  return { behavior: "allow", updatedInput: input };
}

/**
 * The guard of one edit: every tool call of the edit is decided here, and the files it was
 * allowed to write are collected. `stopped()` turns true when the designer presses Stop or the
 * edit is over, after which nothing is allowed (#1177).
 */
export class EditGuard {
  /** Files the edit was allowed to write, relative to `cwd`. */
  readonly changed = new Set<string>();
  /** Scoped mode: what the run was refused (tool or file), in order. */
  readonly refused: string[] = [];

  constructor(
    private readonly o: {
      cwd: string;
      emit: (event: AgentEvent) => void;
      stopped: () => boolean;
      figmaServer?: string | undefined;
      scope?: ToolScope | undefined;
      /** Guest runs (#240): every tool call, also the ones that never ask for permission, goes through the guest checks. */
      sandbox?: RunSandbox | undefined;
      /** `RunOptions.beforeWrite` (#1592): told the file of every write the guard allows, before the tool runs, and what it will leave there (#1780). */
      beforeWrite?: ((file: string, expect?: WriteExpectation) => void) | undefined;
      /** `RunOptions.afterWrite` (#1780): told when a write tool call has finished, its hooks included (its `tool_result` came back). */
      afterWrite?: ((file: string) => void) | undefined;
    },
  ) {}

  /** The SDK's `canUseTool`: allow or deny, and record an allowed write. */
  permit(toolName: string, input: Record<string, unknown>): ToolDecision {
    // Stop (#1177): a tool call still in flight when the designer pressed Stop must not edit.
    if (this.o.stopped()) return { behavior: "deny", message: "The designer stopped this run; do not change anything." };
    const decision = checkToolUse(toolName, input, this.o.cwd, this.o.figmaServer, this.o.scope, this.o.sandbox);
    if (decision.behavior === "deny") {
      if (this.o.scope) this.refused.push(this.describe(toolName, input));
      return decision;
    }
    if (WRITE_TOOLS.has(toolName) && typeof input.file_path === "string") {
      const { rel } = resolveInside(this.o.cwd, input.file_path);
      this.changed.add(rel);
      this.announce(toolName, input, rel);
      this.o.emit({ type: "file-changed", message: `Editing ${rel}`, file: rel });
    }
    return decision;
  }

  /**
   * The SDK's `PreToolUse` hook, which runs before every tool call (also the ones that never
   * ask for permission, like a read inside the project). It only enforces Stop, the scoped
   * limits and a guest's sandbox (#240: a read of `.env` inside the project never asks); an open
   * host run is left to `permit`, exactly as before the hook existed.
   * Returns the refusal, or undefined to let the call go on to the normal permission flow.
   */
  preToolUse(toolName: string, input: Record<string, unknown>): string | undefined {
    if (this.o.stopped()) return "The designer stopped this run; do not change anything.";
    if (!this.o.scope && !this.o.sandbox) {
      // #1592: also a write that never asks for permission (`permit` is then never called).
      if (WRITE_TOOLS.has(toolName) && typeof input.file_path === "string") this.announce(toolName, input, input.file_path);
      return undefined;
    }
    const decision = checkToolUse(toolName, input, this.o.cwd, this.o.figmaServer, this.o.scope, this.o.sandbox);
    if (decision.behavior !== "deny") {
      // #1592: also a write the project's own settings allow without asking (`permit` is then never called).
      if (WRITE_TOOLS.has(toolName) && typeof input.file_path === "string") this.announce(toolName, input, input.file_path);
      return undefined;
    }
    if (this.o.scope) this.refused.push(this.describe(toolName, input));
    return decision.message;
  }

  /** Write tool calls seen in the stream whose result has not come back (#1780): tool_use id → root-relative file. */
  private readonly openWrites = new Map<string, string>();

  /**
   * The stream showed a `tool_use` block (#1780). A write's result comes back (`toolResult`) only once
   * the tool has run and its PostToolUse hooks with it, so its end is known.
   */
  toolUse(block: { id?: unknown; name?: unknown; input?: unknown }): void {
    if (typeof block.id !== "string" || typeof block.name !== "string" || !WRITE_TOOLS.has(block.name)) return;
    const input = block.input && typeof block.input === "object" ? (block.input as Record<string, unknown>) : {};
    if (typeof input.file_path !== "string") return;
    try {
      this.openWrites.set(block.id, resolveInside(this.o.cwd, input.file_path).rel);
    } catch {
      // outside the project: the guard refuses it anyway
    }
  }

  /** The stream showed the `tool_result` of `id` (#1780): that write, and its hooks, are done. */
  toolResult(id: unknown): void {
    if (typeof id !== "string") return;
    const rel = this.openWrites.get(id);
    if (rel === undefined) return;
    this.openWrites.delete(id);
    this.o.afterWrite?.(rel);
  }

  /** Every `tool_use` and `tool_result` block of a stream message (#1780). */
  see(msg: SdkMessage): void {
    for (const block of msg.message?.content ?? []) {
      if (block.type === "tool_use") this.toolUse(block);
      else if (block.type === "tool_result") this.toolResult(block.tool_use_id);
    }
  }

  /**
   * `beforeWrite` for a write tool call, with the text it will leave when that can be told exactly
   * (#1780), and only when its end will be known too (its `tool_use` was seen, so its `tool_result`
   * will be): a project's hook may rewrite the file after the tool, and without knowing when the
   * call is over that rewrite would look like someone else's. Otherwise the rules without one apply.
   */
  private announce(toolName: string, input: Record<string, unknown>, file: string): void {
    if (!this.o.beforeWrite) return;
    let rel: string | undefined;
    try {
      rel = resolveInside(this.o.cwd, file).rel;
    } catch {
      rel = undefined;
    }
    const known = !!this.o.afterWrite && rel !== undefined && [...this.openWrites.values()].includes(rel);
    const expect = known ? expectedWrite(toolName, input, resolve(this.o.cwd, file)) : undefined;
    if (expect) this.o.beforeWrite(file, { ...expect, hooks: true });
    else this.o.beforeWrite(file);
  }

  private describe(toolName: string, input: Record<string, unknown>): string {
    const p = input.file_path ?? input.path;
    return typeof p === "string" ? `${toolName} ${p}` : toolName;
  }
}

/** The `hooks` option that routes the SDK's `PreToolUse` event to `decide` (see `EditGuard.preToolUse`). */
export function preToolUseHooks(decide: (toolName: string, input: Record<string, unknown>) => string | undefined): Record<string, unknown> {
  const hook = async (input: { tool_name?: unknown; tool_input?: unknown }): Promise<Record<string, unknown>> => {
    const tool = typeof input?.tool_name === "string" ? input.tool_name : "";
    const args = input?.tool_input && typeof input.tool_input === "object" ? (input.tool_input as Record<string, unknown>) : {};
    const refusal = decide(tool, args);
    if (refusal === undefined) return {};
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: refusal } };
  };
  return { PreToolUse: [{ hooks: [hook] }] };
}

/** One user message for the SDK's streaming input (an Anthropic Messages API user message). */
export interface SdkUserMessage {
  type: "user";
  message: { role: "user"; content: ClaudeContentBlock[] };
  parent_tool_use_id: null;
}

export type ClaudeContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

/**
 * Reference images (#269): the content blocks Claude receives, the images first (as image
 * content blocks) and then the text prompt. Pure, so it is unit-tested without the SDK.
 */
export function buildClaudeContent(task: EditTask, prompt: EditPromptOptions = {}): ClaudeContentBlock[] {
  const images: ClaudeContentBlock[] = (task.images ?? []).map((img) => ({
    type: "image",
    source: { type: "base64", media_type: img.mediaType, data: img.data },
  }));
  return [...images, { type: "text", text: buildEditPrompt(task, prompt) }];
}

/** One streaming-input user message carrying the edit prompt (and its reference images). */
export function claudeUserMessage(task: EditTask, prompt: EditPromptOptions = {}): SdkUserMessage {
  return { type: "user", message: { role: "user", content: buildClaudeContent(task, prompt) }, parent_tool_use_id: null };
}

/** The subset of SDK messages ClaudeAgent reads. */
export interface SdkMessage {
  type: string;
  subtype?: string;
  result?: string;
  errors?: string[];
  /** On `result` (#995): token usage, cost and per-model usage. */
  usage?: unknown;
  total_cost_usd?: unknown;
  modelUsage?: unknown;
  /** The Claude Code session the message belongs to (#1701): one per process, kept by a warm session. */
  session_id?: unknown;
  /** On `result` (#1701): what Claude Code measured of the turn itself. Read by claude-marks.ts. */
  ttft_ms?: unknown;
  time_to_request_ms?: unknown;
  duration_api_ms?: unknown;
  num_turns?: unknown;
  /** On `assistant`, `usage` is what that model call was sent and returned (#1701). */
  message?: { content?: Array<{ type: string; text?: string; name?: string; input?: Record<string, unknown>; id?: string; tool_use_id?: string }>; usage?: unknown };
}

/** The subset of the SDK's `query()` that ClaudeAgent uses. */
export type QueryFn = (params: {
  prompt: string | AsyncIterable<SdkUserMessage>;
  options: Record<string, unknown>;
}) => AsyncIterable<SdkMessage>;

/** `Read src/App.tsx` for a progress line. */
export function describeTool(name: string, input: Record<string, unknown> | undefined, cwd: string): string {
  const p = input?.file_path ?? input?.path ?? input?.pattern;
  if (typeof p !== "string") return name;
  try {
    return `${name} ${resolveInside(cwd, p).rel || "."}`;
  } catch {
    return `${name} ${p}`;
  }
}
