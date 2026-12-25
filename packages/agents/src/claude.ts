/**
 * ClaudeAgent: drives Claude Code through the Claude Agent SDK for TypeScript
 * (`@anthropic-ai/claude-agent-sdk`), using the user's existing Claude Code
 * login. No API key lives in this repo.
 *
 * The SDK is a regular dependency of @inspa/core, so it always comes with
 * Inspa (#184). It is still loaded lazily on first use, so tests and the
 * FakeAgent never load it. Signing in to Claude Code is the only manual step.
 *
 * The agent is restricted to the project `cwd`: only file tools are allowed,
 * and every path they touch must be inside `cwd` (see `checkToolUse` in claude-tools.ts).
 *
 * Two modes (#1370, mode.ts): an edit on one element runs **scoped** (read and edit tools,
 * the named files, `SCOPED_MAX_TURNS` turns) and is retried once as the **open** task when
 * it cannot finish there. Everything else runs open, as before.
 *
 * Two paths (#1371): **cold**, one `query()` per edit (a new Claude Code process each time),
 * and **warm**, the next message of a process kept alive for the design session
 * (claude-warm.ts). The warm path is used for single edits when `warm` is on; when it cannot
 * serve an edit, the edit runs cold, so the designer never sees a warm-path error.
 *
 * Providers (#241, provider.ts): with Amazon Bedrock or Google Vertex AI picked, every Claude Code
 * process this adapter starts (cold, warm and planning) gets that provider's env; with none, it
 * inherits inspa's own env, as before.
 *
 * Model services (model-services.ts): with `service`, the same agent runs on another company's model with the
 * person's key. Only the process's env and the name differ, so every limit here holds for those models too.
 */
import { createHash } from "node:crypto";
import { formatSourceLabel, MODEL_SERVICE_NAMES, type Effort, type ModelServiceId } from "@inspa/protocol";
import { splitHeadline } from "./headline.js";
import { buildPlanPrompt } from "./plan.js";
import type { EditPlanRequest, PlanRequest } from "./plan-requests.js";
import { buildEditPlanPrompt } from "./edit-plan.js";
import { buildEditPrompt, type EditPromptOptions } from "./prompt.js";
import { AgentError, toServiceError, withAgentErrors } from "./errors.js";
import { serviceEnv, serviceVars, withoutKey, type ServiceConnection } from "./model-services.js";
import { providerEnv, providerFor, providerKey, type AgentProviderConfig, type ProviderConfigError } from "./provider.js";
import { throwIfAborted } from "./adapter.js";
import { claudeUsage, serviceUsage } from "./usage.js";
import { assertKnownSandbox, guestEnv, SandboxUnavailable, type RunSandbox } from "./guest-sandbox.js";
import {
  DISALLOWED_TOOLS,
  EditGuard,
  WRITE_TOOLS,
  checkToolUse,
  disallowedToolsFor,
  claudeUserMessage,
  describeTool,
  preToolUseHooks,
  toolScope,
  toolOptionsFor,
  type ToolDecision,
} from "./claude-tools.js";
import type { QueryFn, SdkUserMessage } from "./claude-sdk.js";
import { StartMarks } from "./claude-marks.js";
import { askServer, type AskSdk } from "./claude-ask.js";
import { defaultWarmPool, WarmFailure, type StartupFn, type WarmPool } from "./claude-warm.js";
import { claudeExtraServers, extraKey, type ExtraServer } from "./extra-servers.js";
import { claudeLookServer, LOOK_TURNS, type LookServer } from "./look-tools.js";
import { OPEN_MAX_TURNS, runWithModes, SCOPED_MAX_TURNS, SCOPED_TOOLS, ScopedRunIncomplete, WIDER_MARKER, type ModeAttempt } from "./mode.js";
import type { AgentAdapter, EditResult, EditTask, RunOptions, SessionPrimer } from "./adapter.js";
import { skillAnswer } from "./skills.js";
import type { AgentUsage } from "./types.js";

// The tool allow-list and the path guard live in claude-tools.ts; these names stay importable from here.
export {
  ALLOWED_TOOLS,
  DISALLOWED_TOOLS,
  SCOPED_DISALLOWED_TOOLS,
  EditGuard,
  buildClaudeContent,
  checkToolUse,
  disallowedToolsFor,
  preToolUseHooks,
  type ToolDecision,
  type ToolScope,
} from "./claude-tools.js";
export type { ClaudeContentBlock, QueryFn, SdkMessage, SdkUserMessage } from "./claude-sdk.js";

/** The shared edit prompt lives in `prompt.ts` (#1081); this name stays for existing callers. */
export { buildEditPrompt as buildClaudePrompt } from "./prompt.js";

/** The `prompt` for `query()`: the plain text, or (with images) a one-message stream carrying them. */
export function claudePromptInput(task: EditTask, prompt: EditPromptOptions = {}): string | AsyncIterable<SdkUserMessage> {
  if (!task.images?.length) return buildEditPrompt(task, prompt);
  const msg = claudeUserMessage(task, prompt);
  return (async function* () {
    yield msg;
  })();
}

export interface ClaudeAgentOptions {
  /** Model id or alias passed to the SDK. Default: the user's Claude Code default. */
  model?: string;
  /** How much the model thinks before it answers. Default: the user's Claude Code default. */
  effort?: Effort;
  /** Maximum agent turns of an open run. Default 30. A scoped run (#1370) has `SCOPED_MAX_TURNS`. */
  maxTurns?: number;
  /** Inject `query` (tests use a stub; production loads the SDK lazily). */
  query?: QueryFn;
  /**
   * Warm agent (#1371): keep one Claude Code process alive per project folder and run single
   * edits as its next message. Default off; `getAgentFor(root, "edit")` turns it on.
   */
  warm?: boolean;
  /** Inject the SDK's `startup` (tests use a stub). With `query` injected and this not, the warm path stays off. */
  startup?: StartupFn;
  /** The pool that holds the warm sessions. Default: one per process. */
  pool?: WarmPool;
  /** Shut the warm agent down after this long idle. Default 5 minutes. */
  warmIdleMs?: number;
  /** Give up on a warm agent that sends nothing for this long after a prompt. Default 20 s. */
  warmFirstMessageMs?: number;
  /**
   * The cloud the model calls go through (#241). Bedrock and Vertex apply; any other provider means
   * Claude Code's own login. `getAgentFor` passes the user's saved provider.
   */
  provider?: AgentProviderConfig;
  /** The saved provider can't be used (#241): every run fails with its plain fix instead of starting. */
  providerError?: ProviderConfigError;
  /** Run on this model service, with the person's key. `key: ""`: it was removed, so a run says to add it. Needs `model`. */
  service?: ServiceConnection;
  /**
   * The env the provider's switches are added to (#241), and the one a guest's run (#240) is reduced from
   * (`guestEnv`). Default: `process.env`; tests pass their own.
   */
  env?: Record<string, string | undefined>;
  /**
   * The Claude Code executable to run (#1390): read before every process start, so a copy installed or fetched
   * since is used at once. Undefined (or returning undefined) leaves it to the SDK, which runs the one it ships with.
   * `getAgent` passes find-agent.ts's `findAgentExecutable`.
   */
  executable?: () => string | undefined;
}

/**
 * The `query()` options a guest's run (#240) adds: the Claude Code process gets `guestEnv` (the SDK's `env`
 * replaces the process environment, it does not merge), and only the MCP servers Inspa passes (none), never the
 * project's `.mcp.json`. Empty for the host's own run. Pure, so it is unit-tested.
 */
export function guestQueryOptions(sandbox: RunSandbox | undefined, env: Record<string, string | undefined>): Record<string, unknown> {
  if (sandbox !== "guest") return {};
  return { env: guestEnv(env, "claude"), strictMcpConfig: true, mcpServers: {} };
}

/**
 * Why a guest's run (#240) can't go through Bedrock or Vertex (#241): Claude Code would need the host's cloud
 * keys in its env, which `guestEnv` drops, and without them it would quietly use another sign-in.
 */
export const CLAUDE_GUEST_PROVIDER_UNAVAILABLE =
  "it would need the host's cloud keys for Bedrock or Vertex, which a guest's run never gets; switch the agent's provider to Claude's own sign-in for guest runs";

const SDK_PACKAGE = "@anthropic-ai/claude-agent-sdk";

async function loadSdk(): Promise<{ query: QueryFn; startup?: StartupFn } & Partial<AskSdk>> {
  try {
    return (await import(SDK_PACKAGE)) as { query: QueryFn; startup?: StartupFn } & Partial<AskSdk>;
  } catch (err) {
    throw new Error(
      `Inspa could not load ${SDK_PACKAGE}, which ships with Inspa; its install looks incomplete. ` +
        `Reinstall Inspa, then try again. (${(err as Error).message})`,
      { cause: err },
    );
  }
}

/** `fn` with `pathToClaudeCodeExecutable` added to its options (#1390); `fn` itself when there is no path. */
export function withExecutable<P extends { options: Record<string, unknown> }, R>(fn: (params: P) => R, exe: string | undefined): (params: P) => R {
  return exe ? (params) => fn({ ...params, options: { ...params.options, pathToClaudeCodeExecutable: exe } }) : fn;
}

export class ClaudeAgent implements AgentAdapter {
  /** Who a run is credited to: the model service, else `claude`. */
  readonly name: "claude" | ModelServiceId;
  /** The same, for a person. */
  private readonly label: string;
  constructor(private readonly options: ClaudeAgentOptions = {}) {
    this.name = options.service?.id ?? "claude";
    this.label = options.service ? MODEL_SERVICE_NAMES[options.service.id] : "Claude";
  }

  /** Classified failures: in the service's name, and without its key. */
  private guarded<T>(fn: () => Promise<T>): Promise<T> {
    const service = this.options.service;
    if (!service) return withAgentErrors("claude", fn);
    return fn().catch((err: unknown) => {
      throw toServiceError(this.label, (text) => withoutKey(text, service.key), err);
    });
  }

  /** The model passed to the SDK (#524); undefined = the user's Claude Code default. */
  get model(): string | undefined {
    return this.options.model;
  }

  private get pool(): WarmPool {
    return this.options.pool ?? defaultWarmPool;
  }

  /** The warm path needs the SDK's `startup`: the real one, or an injected stub next to an injected `query`. */
  private get warmEnabled(): boolean {
    return !!this.options.warm && (!!this.options.startup || !this.options.query);
  }

  private async query(): Promise<QueryFn> {
    return withExecutable(this.options.query ?? (await loadSdk()).query, this.options.executable?.());
  }

  /** The provider this adapter runs through (#241): Bedrock, Vertex, or `anthropic` (Claude Code's own login). */
  get provider(): AgentProviderConfig {
    return providerFor("claude", this.options.provider);
  }

  /**
   * The env for a Claude Code process (#241): the provider's, or undefined to inherit inspa's own (the
   * SDK's `env` replaces the child's whole environment, so it is only set when a provider needs it).
   * Throws the saved provider's plain fix when it can't be used.
   */
  childEnv(): Record<string, string | undefined> | undefined {
    const bad = this.options.providerError;
    if (bad) throw new AgentError(bad.message, "auth", "claude", bad.fix, { cause: bad });
    const service = this.options.service;
    if (service) {
      if (!service.key) throw new Error("authentication required: no key is saved");
      return serviceEnv(service, this.options.model ?? "", this.options.env ?? process.env);
    }
    const p = this.provider;
    return p.kind === "anthropic" ? undefined : providerEnv(p, this.options.env ?? process.env).env;
  }

  /** The warm pool's key for this adapter's provider; undefined for Claude Code's own login (#241). */
  private get warmProviderKey(): string | undefined {
    const service = this.options.service;
    if (service) return `${service.id}:${service.address ?? 0}:${createHash("sha256").update(service.key).digest("hex")}`;
    const p = this.provider;
    return p.kind === "anthropic" ? undefined : providerKey(p);
  }

  /** Failures are classified (#1222): `AgentError` with a kind and a one-line fix. */
  run(task: EditTask, opts: RunOptions): Promise<EditResult> {
    return this.guarded(async () => {
      throwIfAborted(opts.signal);
      assertKnownSandbox("Claude", task.sandbox);
      this.childEnv(); // #241: a provider that can't be used fails here, before any warm or cold start
      // #240 + #241: a guest's run gets `guestEnv`, which has no cloud keys, so it can't go through Bedrock or Vertex.
      if (task.sandbox === "guest" && this.provider.kind !== "anthropic") throw new SandboxUnavailable("Claude", "guest", CLAUDE_GUEST_PROVIDER_UNAVAILABLE);
      // #1370: scoped for a one-element edit, retried once as the open task when it cannot finish.
      return runWithModes(task, opts, (attempt) => this.attempt(task, attempt, opts));
    });
  }

  /**
   * Warm agent (#1371): the designer selected something, so start the Claude Code process now
   * (no model call) and keep it for the edits that follow. Never throws.
   */
  prepare(opts: { cwd: string; primer?: () => SessionPrimer; look?: LookServer; servers?: readonly ExtraServer[] }): void {
    if (!this.warmEnabled) return;
    void this.startWarm(opts.cwd, opts.primer, opts.look, opts.servers).catch(() => undefined);
  }

  private async startWarm(cwd: string, primer?: () => SessionPrimer, look?: LookServer, servers?: readonly ExtraServer[]): Promise<void> {
    const env = this.childEnv();
    // An injected startup (tests) prepares the pool in this same tick, before any await: a run that
    // follows prepare() at once must find the session (#1371). Only the real SDK is loaded here.
    const sdk = this.options.startup ? undefined : await loadSdk();
    const sdkStartup = this.options.startup ?? sdk?.startup;
    const startup = typeof sdkStartup === "function" ? withExecutable(sdkStartup, this.options.executable?.()) : undefined;
    const hasAsk = !!sdk?.tool && !!sdk.createSdkMcpServer;
    if (typeof startup !== "function") return; // an SDK without startup(): every edit runs cold
    this.pool.prepare({
      cwd,
      model: this.options.model,
      effort: this.options.effort,
      ...(env ? { env, provider: this.warmProviderKey } : {}),
      startup,
      ...(hasAsk ? { askServer: (current: () => RunOptions["ask"] | undefined) => askServer(sdk as AskSdk, current) } : {}),
      primer,
      ...(look ? { look } : {}),
      ...(servers?.length ? { servers } : {}),
      idleMs: this.options.warmIdleMs,
      firstMessageMs: this.options.warmFirstMessageMs,
    });
  }

  /** One run of the agent in the given mode: on the warm session when there is one, else cold. */
  private async attempt(task: EditTask, attempt: ModeAttempt, opts: RunOptions): Promise<EditResult> {
    const maxTurns =
      attempt.mode === "scoped"
        ? Math.min(SCOPED_MAX_TURNS + (opts.look ? LOOK_TURNS : 0) + (opts.servers?.length ? LOOK_TURNS : 0), this.options.maxTurns ?? Infinity)
        : (this.options.maxTurns ?? OPEN_MAX_TURNS);
    // Options run cold in their own worktrees.
    // A guest's run (#240) runs cold too: its process gets the guest env, which a kept-alive process does not have.
    const warmable = this.warmEnabled && task.variant === undefined && task.sandbox === undefined;
    const session = warmable
      ? this.pool.take(opts.cwd, this.options.model, this.warmProviderKey, task.chat, extraKey(opts.servers), this.options.effort)
      : undefined;
    if (session) {
      try {
        const done = await session.run(task, attempt, opts, { maxTurns });
        const usage = serviceUsage(done.usage, this.options.service?.id);
        return usage ? { ...done, usage } : done;
      } catch (err) {
        // Only a warm-path failure that wrote nothing is retried cold; the rest is the edit's own outcome.
        if (!(err instanceof WarmFailure)) throw err;
        if (err.wrote) throw err.reason;
        (opts.onEvent ?? (() => {}))({ type: "status", message: `${this.label}: starting a fresh agent for this edit` });
      }
    } else if (warmable) {
      // #1701: a warm agent that could not start used to be silent, and the edit just ran cold. Say why, once.
      const why = this.pool.startFailure(opts.cwd);
      if (why)
        (opts.onEvent ?? (() => {}))({ type: "status", message: `${this.label}: the warm agent could not start (${why}); this edit runs on a fresh agent` });
    }
    return this.coldAttempt(task, attempt, opts, maxTurns);
  }

  /** The cold path: one `query()` (one Claude Code process) for this one run. */
  private async coldAttempt(task: EditTask, attempt: ModeAttempt, opts: RunOptions, maxTurns: number): Promise<EditResult> {
    throwIfAborted(opts.signal);
    const emit = opts.onEvent ?? (() => {});
    const query = await this.query();
    const cwd = opts.cwd;
    const scope = attempt.mode === "scoped" && attempt.files ? toolScope(task, SCOPED_TOOLS, attempt.files) : undefined;

    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const guard = new EditGuard({
      cwd,
      emit,
      stopped: () => abortController.signal.aborted,
      scope,
      sandbox: task.sandbox,
      servers: opts.servers,
      beforeWrite: opts.beforeWrite,
      afterWrite: opts.afterWrite,
    });

    const options: Record<string, unknown> = {
      cwd,
      abortController,
      maxTurns,
      permissionMode: "default",
      disallowedTools: disallowedToolsFor(!!scope, task.sandbox),
      ...toolOptionsFor(cwd, !!scope, task.sandbox),
      settingSources: ["project"],
      // The project's own MCP servers would be offered and then refused: leave them out.
      strictMcpConfig: true,
      canUseTool: async (toolName: string, input: Record<string, unknown>): Promise<ToolDecision> => guard.permit(toolName, input),
      ...guestQueryOptions(task.sandbox, this.options.env ?? process.env),
    };
    // Scoped (#1370): also check the calls that never ask for permission (a read inside the project).
    // An open run too (#1592): the hook only says which file a write is about to change, also for a write
    // the project's own settings allow without asking.
    options.hooks = preToolUseHooks((toolName, input) => guard.preToolUse(toolName, input));
    if (this.options.model) options.model = this.options.model;
    if (this.options.effort) options.effort = this.options.effort;
    // #241: Bedrock / Vertex. Never for a guest's run (#240), whose env is `guestEnv` (run() refuses one with a provider).
    const env = this.childEnv();
    if (env && task.sandbox === undefined) options.env = env;
    // A guest's run keeps its own short env; the service's address, key and model are all it adds.
    else if (this.options.service) options.env = { ...(options.env as Record<string, string>), ...serviceVars(this.options.service, this.options.model ?? "") };
    if (opts.look && task.sandbox === undefined) options.mcpServers = claudeLookServer(opts.look);
    if (opts.servers?.length && task.sandbox === undefined) {
      const extra = claudeExtraServers(opts.servers);
      options.mcpServers = { ...(options.mcpServers as object | undefined), ...extra.mcpServers };
      options.disallowedTools = [...(options.disallowedTools as string[]), ...extra.disallowedTools];
      options.env = { ...((options.env as Record<string, string> | undefined) ?? this.options.env ?? process.env), ...extra.env };
    }
    // RN-6: a run that can ask the designer (an editor run) gets the in-process ask_designer tool.
    if (opts.ask && task.sandbox === undefined && !this.options.query) {
      const sdk = await loadSdk();
      if (sdk.tool && sdk.createSdkMcpServer)
        options.mcpServers = { ...(options.mcpServers as object | undefined), inspa: askServer(sdk as AskSdk, () => opts.ask) };
    }

    const prompt: EditPromptOptions = { ...(scope ? { scopedFiles: scope.files } : {}), ...(attempt.retry ? { retry: attempt.retry } : {}) };
    emit({ type: "status", message: `${this.label}: working on ${formatSourceLabel(task.context.target)}` });
    // #1701: where the start of the run goes. A cold run is a new process and a new session: turn 1.
    const marks = new StartMarks({ onMark: opts.onMark, turn: 1, warm: false });
    if (opts.onMark) marks.prompt(buildEditPrompt(task, prompt).length, scope?.files.length, task.images?.length);
    let summary = "";
    let usage: AgentUsage | undefined;
    try {
      for await (const msg of query({ prompt: claudePromptInput(task, prompt), options })) {
        marks.see(msg);
        guard.see(msg); // #1780: where each write tool call begins and ends
        if (msg.type === "assistant") {
          for (const block of msg.message?.content ?? []) {
            if (block.type === "text" && block.text) emit({ type: "text", message: block.text });
            if (block.type === "tool_use" && block.name) {
              emit({ type: "tool", tool: block.name, message: describeTool(block.name, block.input, cwd) });
            }
          }
        } else if (msg.type === "result") {
          usage = serviceUsage(claudeUsage(msg, this.options.model), this.options.service?.id);
          if (msg.subtype === "success") summary = msg.result ?? "";
          else if (scope && msg.subtype === "error_max_turns") {
            throw new ScopedRunIncomplete(`it hit the limit of ${maxTurns} turns`, [...guard.changed].sort(), usage);
          } else throw new Error(`${this.label} run failed (${msg.subtype ?? "error"}): ${(msg.errors ?? []).join("; ")}`);
        }
      }
    } finally {
      opts.signal?.removeEventListener("abort", onAbort);
    }
    throwIfAborted(opts.signal);
    // Refused a file outside its list and changed nothing: it needed more than the scoped files.
    if (scope && guard.changed.size === 0 && guard.refused.length && !summary.includes(WIDER_MARKER)) {
      throw new ScopedRunIncomplete(`it was refused ${guard.refused[0]}`, [], usage);
    }
    const reply = splitHeadline(summary);
    return {
      changedFiles: [...guard.changed].sort(),
      announced: true, // every write goes through the guard first (#1592)
      summary: reply.summary || `${this.label} finished without a summary.`,
      ...(reply.headline ? { headline: reply.headline } : {}),
      ...(usage ? { usage } : {}),
    };
  }

  plan(req: PlanRequest, opts: RunOptions): Promise<string> {
    return this.guarded(async () => {
      const env = this.childEnv();
      return runPlan(await this.query(), buildPlanPrompt(req), `planning ${req.n} directions`, opts, this.options, env, this.label);
    });
  }

  /** Plan first (#736): the same read-only planning query, asking for a plan and questions. */
  planEdit(req: EditPlanRequest, opts: RunOptions): Promise<string> {
    return this.guarded(async () => {
      const env = this.childEnv();
      return runPlan(await this.query(), buildEditPlanPrompt(req), "planning the change", opts, this.options, env, this.label);
    });
  }

  /** Open run (#1133): the same read-only planning query, answered with the plan's `PLAN:` lines. */
  planOpen(_task: EditTask, prompt: string, opts: RunOptions): Promise<string> {
    return this.guarded(async () => {
      const env = this.childEnv();
      return runPlan(await this.query(), prompt, "finding what to change", opts, this.options, env, this.label);
    });
  }
}

/** Read-only tools the planner may use to look at the component and its CSS. */
export const PLAN_TOOLS = ["Read", "Glob", "Grep", "LS"] as const;

/** Run a planning query: read-only tools inside `cwd`, returns the final answer text. */
async function runPlan(
  query: QueryFn,
  prompt: string,
  what: string,
  opts: RunOptions,
  { model, effort }: Pick<ClaudeAgentOptions, "model" | "effort"> = {},
  env?: Record<string, string | undefined>,
  label = "Claude",
): Promise<string> {
  throwIfAborted(opts.signal);
  const emit = opts.onEvent ?? (() => {});
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  const options: Record<string, unknown> = {
    cwd: opts.cwd,
    abortController,
    maxTurns: opts.turns ?? 8,
    permissionMode: "default",
    disallowedTools: [...DISALLOWED_TOOLS, ...WRITE_TOOLS],
    tools: toolOptionsFor(opts.cwd, false).tools.filter((t) => !WRITE_TOOLS.has(t)),
    skills: toolOptionsFor(opts.cwd, false).skills,
    settingSources: ["project"],
    hooks: preToolUseHooks((toolName, input) => {
      // A skill opens without asking `canUseTool`.
      const decision = toolName === "Skill" ? checkToolUse(toolName, input, opts.cwd) : undefined;
      return decision?.behavior === "deny" ? decision.message : undefined;
    }),
    canUseTool: async (toolName: string, input: Record<string, unknown>) => {
      const skill = toolName === "Skill" ? skillAnswer(input, opts.cwd) : undefined;
      if (skill) return { behavior: "deny", message: skill };
      if (!(PLAN_TOOLS as readonly string[]).includes(toolName)) {
        return { behavior: "deny", message: "Planning is read-only: do not edit files." };
      }
      return checkToolUse(toolName, input, opts.cwd);
    },
  };
  if (model) options.model = model;
  if (effort) options.effort = effort;
  if (env) options.env = env; // #241
  emit({ type: "status", message: `${label}: ${what}` });
  let answer = "";
  try {
    for await (const msg of query({ prompt, options })) {
      if (msg.type === "result") {
        if (msg.subtype === "success") answer = msg.result ?? "";
        else throw new Error(`${label} planning failed (${msg.subtype ?? "error"}): ${(msg.errors ?? []).join("; ")}`);
      }
    }
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
  }
  throwIfAborted(opts.signal);
  return answer;
}
