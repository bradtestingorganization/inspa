/**
 * What a Claude run may touch: the tool allow-list, the path guard (`checkToolUse`) and the
 * per-edit `EditGuard` built from them. One guard decides every tool call of one edit, whether
 * the edit runs as its own cold `query()` or as one message of a warm session (#1371), so the
 * security model is the same on every message.
 *
 * `claude.ts` re-exports the public names, so existing imports keep working.
 */
import { resolve } from "node:path";
import { GUEST_DISALLOWED_TOOLS, guestToolRefusal, type RunSandbox } from "./guest-sandbox.js";
import { mayUseExtra, type ExtraServer } from "./extra-servers.js";
import { isLookTool } from "./look-tools.js";
import { WIDER_MARKER } from "./mode.js";
import { isInside, resolveInside } from "./paths.js";
import { buildEditPrompt, type EditPromptOptions } from "./prompt.js";
import { skillAnswer, skillNames } from "./skills.js";
import type { AgentEvent, EditTask, WriteExpectation } from "./adapter.js";
import { expectedWrite } from "./write-expect.js";
import type { ClaudeContentBlock, SdkMessage, SdkUserMessage } from "./claude-sdk.js";

/** File tools the agent may use, all confined to `cwd`. */
export const ALLOWED_TOOLS = ["Read", "Edit", "MultiEdit", "Write", "Glob", "Grep", "LS"] as const;
/** Tools that write files. */
export const WRITE_TOOLS = new Set(["Edit", "MultiEdit", "Write"]);
/**
 * Tools disabled outright (shell, network, sub-agents). The last one is a rule, not a tool: it also keeps the running
 * Inspa's address and token out of what Grep and Glob find, where no path names the file (`readsServerFile`).
 */
export const DISALLOWED_TOOLS = ["Bash", "BashOutput", "KillShell", "WebFetch", "WebSearch", "Task", "NotebookEdit", "Read(**/.inspa/server.json)"];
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
/**
 * What a run starts Claude Code with: Inspa's file tools and the project's own skills, nothing else. Without `tools`
 * Claude Code offers all of its own (Workflow, ScheduleWakeup, ...), and without `skills` it offers the ones it ships
 * with, which it opens without asking `canUseTool`. A project skill is still answered as text (`checkToolUse`).
 */
export function toolOptionsFor(cwd: string, scoped: boolean, sandbox?: RunSandbox): { tools: string[]; skills: string[] } {
  const off = new Set(disallowedToolsFor(scoped, sandbox));
  const skills = sandbox === "guest" ? [] : skillNames(cwd);
  return { tools: [...ALLOWED_TOOLS.filter((t) => !off.has(t)), ...(skills.length ? ["Skill"] : [])], skills };
}
/** Tool input keys that carry a filesystem path. */
const PATH_KEYS = ["file_path", "path", "notebook_path"] as const;

/** `answered`: the call was not run, but the message holds what it asked for (a skill's instructions), so it is no refusal. */
export type ToolDecision = { behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string; answered?: true };

/** Scoped mode (#1370): the only tools and files (root-relative, forward slashes) a run may use. */
export interface ToolScope {
  tools: readonly string[];
  files: readonly string[];
  /** Files it may read and not change: the saved context the prompt names. */
  reads?: readonly string[];
}

/** The scope of a scoped run of `task`, with the saved context its prompt names. */
export const toolScope = (task: Pick<EditTask, "contextFiles">, tools: readonly string[], files: readonly string[]): ToolScope => ({
  tools,
  files,
  ...(task.contextFiles?.length ? { reads: task.contextFiles.map((f) => f.path) } : {}),
});

/** True when a call names the file that holds the running Inspa's address and token. */
function readsServerFile(input: Record<string, unknown>, cwd: string): boolean {
  return PATH_KEYS.some((key) => {
    const value = input[key];
    return typeof value === "string" && /(^|[\\/])\.inspa[\\/]server\.json$/i.test(resolve(cwd, value.trim()));
  });
}

/**
 * Decide whether the agent may run `toolName` with `input` inside `cwd`.
 * With `scope` (a scoped run), only its tools on its files. With `sandbox: "guest"` (#240), also only the
 * guest tools and never a secret file (`guestToolRefusal`).
 * Pure apart from following symlinks, so it is unit-tested without calling any AI.
 */
export function checkToolUse(toolName: string, input: Record<string, unknown>, cwd: string, scope?: ToolScope, sandbox?: RunSandbox): ToolDecision {
  // RN-6: the designer question is not a file tool; it never edits anything.
  if (toolName === "mcp__inspa__ask_designer" && sandbox !== "guest") return { behavior: "allow", updatedInput: input };
  // Only Inspa's own server has these names (`strictMcpConfig`), and they only look.
  if (isLookTool(toolName) && sandbox !== "guest") return { behavior: "allow", updatedInput: input };
  if (sandbox === "guest") {
    const refusal = guestToolRefusal(toolName, input, cwd);
    if (refusal) return { behavior: "deny", message: refusal };
    if (toolName.startsWith("mcp__")) return { behavior: "allow", updatedInput: input }; // inspa's own read tools
  }
  // A skill is opened as text, never through the tool: that would also apply the tools, hooks and commands it lists.
  const skill = toolName === "Skill" && sandbox !== "guest" ? skillAnswer(input, cwd) : undefined;
  if (skill) return { behavior: "deny", message: skill, answered: true };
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
    if (readsServerFile({ [key]: value }, cwd)) return { behavior: "deny", message: `${value} is Inspa's own; leave it alone.` };
    paths++;
    const { rel } = resolveInside(cwd, value);
    if (WRITE_TOOLS.has(toolName) && rel.startsWith(".inspa/context/"))
      return { behavior: "deny", message: `${value} is what the designer saved for you to read; don't change it.` };
    if (scope && !scope.files.includes(rel) && !(toolName === "Read" && scope.reads?.includes(rel))) {
      return {
        behavior: "deny",
        message: `${value} is not one of this scoped edit's files (${scope.files.join(", ")}). If the change needs it, change nothing and reply "${WIDER_MARKER}: ${rel}".`,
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
      scope?: ToolScope | undefined;
      /** Guest runs (#240): every tool call, also the ones that never ask for permission, goes through the guest checks. */
      sandbox?: RunSandbox | undefined;
      /** `RunOptions.servers`: their tools may be called, as far as the person allowed. */
      servers?: readonly ExtraServer[] | undefined;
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
    const extra = this.extra(toolName);
    if (extra !== undefined) return extra ? { behavior: "deny", message: extra } : { behavior: "allow", updatedInput: input };
    const decision = checkToolUse(toolName, input, this.o.cwd, this.o.scope, this.o.sandbox);
    if (decision.behavior === "deny") {
      if (decision.answered) return { behavior: "deny", message: decision.message };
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

  /** For a tool of a server the person added: why it may not be called, or "" when it may. */
  private extra(toolName: string): string | undefined {
    const may = this.o.sandbox ? undefined : mayUseExtra(toolName, this.o.servers);
    return may === undefined ? undefined : may ? "" : "The designer lets you only read with this server; leave this out and say so.";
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
    // Also one the project's own settings allow without asking.
    const extra = this.extra(toolName);
    if (extra !== undefined) return extra || undefined;
    if (!this.o.scope && !this.o.sandbox) {
      // Claude Code runs these without asking (`permit` is then never called): a skill, and a read inside the project.
      if (toolName === "Skill" || readsServerFile(input, this.o.cwd)) {
        const decision = checkToolUse(toolName, input, this.o.cwd);
        return decision.behavior === "deny" ? decision.message : undefined;
      }
      // #1592: also a write that never asks for permission (`permit` is then never called).
      if (WRITE_TOOLS.has(toolName) && typeof input.file_path === "string") this.announce(toolName, input, input.file_path);
      return undefined;
    }
    const decision = checkToolUse(toolName, input, this.o.cwd, this.o.scope, this.o.sandbox);
    if (decision.behavior !== "deny") {
      // #1592: also a write the project's own settings allow without asking (`permit` is then never called).
      if (WRITE_TOOLS.has(toolName) && typeof input.file_path === "string") this.announce(toolName, input, input.file_path);
      return undefined;
    }
    if (this.o.scope && !decision.answered) this.refused.push(this.describe(toolName, input));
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
