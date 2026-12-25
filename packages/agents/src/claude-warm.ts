/**
 * The warm Claude agent (#1371): one Claude Code process kept alive for the design session,
 * instead of a new process and a new session for every edit. Whether that makes an edit faster
 * is not established: the first real measurement found no difference (#1701, https://inspa.app/docs/agents.html).
 *
 * How it uses the Claude Agent SDK (names as exported by `@anthropic-ai/claude-agent-sdk`; see
 * https://inspa.app/docs/agents.html for the spike):
 *  - `startup({ options })` starts the Claude Code process and finishes its initialize
 *    handshake before any prompt exists. It makes no model call. Inspa calls it when the
 *    designer makes a selection (`ClaudeAgent.prepare`).
 *  - `WarmQuery.query(prompt)` with an `AsyncIterable<SDKUserMessage>` as the prompt
 *    (streaming input): one long-lived `Query` that takes one user message per edit and
 *    answers each with its own `result` message. The conversation, and with it the prompt
 *    cache of everything already said, carries over from edit to edit.
 *
 * Priming: the first message is the full edit prompt (instructions, design tokens) plus the
 * project's shared components; later messages add only the request and its element.
 *
 * Security: the tool list (`DISALLOWED_TOOLS`), `permissionMode` and `settingSources` are the
 * cold path's, fixed when the process starts. `canUseTool` and the `PreToolUse` hook are
 * registered once and hand every call to the `EditGuard` of the edit that is running, so each
 * message gets the same allow-list and path guard as a cold run of that edit (its scoped
 * limits included). With no edit running, every tool call is refused.
 *
 * Lifetime: one session per project folder (`WarmPool`). It is closed when idle for
 * `WARM_IDLE_MS`, after `MAX_WARM_EDITS` edits, on Stop, on any failure, and when Inspa
 * exits. Any failure before the edit wrote a file is a `WarmFailure`, which `ClaudeAgent`
 * answers by running the same edit cold.
 */
import { resolve } from "node:path";
import { formatSourceLabel, type Effort } from "@inspa/protocol";
import { StartMarks } from "./claude-marks.js";
import { followUpContext } from "./follow-up.js";
import { DISALLOWED_TOOLS, EditGuard, claudeUserMessage, describeTool, preToolUseHooks, toolScope, toolOptionsFor, type ToolDecision } from "./claude-tools.js";
import type { SdkMessage, SdkUserMessage } from "./claude-sdk.js";
import { claudeExtraServers, extraKey, type ExtraServer } from "./extra-servers.js";
import { claudeLookServer, type LookServer } from "./look-tools.js";
import { splitHeadline } from "./headline.js";
import { SCOPED_TOOLS, ScopedRunIncomplete, WIDER_MARKER, type ModeAttempt } from "./mode.js";
import type { EditPromptOptions } from "./prompt.js";
import { throwIfAborted } from "./adapter.js";
import { claudeUsage } from "./usage.js";
import type { AgentUsage, EditResult, EditTask, RunOptions, SessionPrimer } from "./adapter.js";

/** Shut the warm agent down after this long without an edit or a selection. */
export const WARM_IDLE_MS = 5 * 60_000;
/**
 * Start a fresh session after this many edits. Every edit stays in the conversation (its prompt, the
 * files it read), so each later model call carries more; a short session keeps that small. The next
 * session's process is started in the background as soon as this one retires, so the switch costs no
 * process start. A guess until real timings exist (see https://inspa.app/docs/agents.html): raise it if they favour it.
 */
export const MAX_WARM_EDITS = 12;
/** A warm agent that sends nothing at all for this long after a prompt is given up on (then the edit runs cold). */
export const WARM_FIRST_MESSAGE_MS = 20_000;

/** The subset of the SDK's `Query` the warm session uses. */
export interface WarmQueryStream extends AsyncIterable<SdkMessage> {
  /** Ends the query and its Claude Code process. */
  close?(): void;
}

/** The subset of the SDK's `WarmQuery` (what `startup()` resolves with). */
export interface WarmQueryLike {
  query(prompt: AsyncIterable<SdkUserMessage>): WarmQueryStream;
  close(): void;
}

/** The subset of the SDK's `startup()` that the warm session uses (tests inject a stub). */
export type StartupFn = (params: { options: Record<string, unknown> }) => Promise<WarmQueryLike>;

/**
 * The warm path could not serve an edit. `wrote` says whether the edit had already written a
 * file: when it had not, the edit can safely run again on the cold path.
 */
export class WarmFailure extends Error {
  override readonly name = "WarmFailure";
  constructor(
    readonly reason: unknown,
    readonly wrote: boolean,
  ) {
    super(reason instanceof Error ? reason.message : String(reason), { cause: reason });
  }
}

/** An async iterable fed by `push`, ended by `end`: the streaming input of the long-lived query. */
class PushStream<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private waiter: ((r: IteratorResult<T>) => void) | undefined;
  private ended = false;

  push(value: T): void {
    if (this.ended) return;
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = undefined;
      w({ value, done: false });
    } else this.buffer.push(value);
  }

  end(): void {
    this.ended = true;
    this.waiter?.({ value: undefined, done: true });
    this.waiter = undefined;
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.buffer.length) return Promise.resolve({ value: this.buffer.shift()!, done: false });
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((r) => (this.waiter = r));
      },
    };
  }
}

export interface WarmSessionOptions {
  cwd: string;
  model?: string | undefined;
  /** How much the model thinks; fixed when the process starts, so a change needs a new session. */
  effort?: Effort | undefined;
  /** The Claude Code process's env (#241, a Bedrock or Vertex provider); undefined inherits inspa's own. */
  env?: Record<string, string | undefined> | undefined;
  /** Which provider `env` is for (provider.ts `providerKey`); a session is only reused for the same one. */
  provider?: string | undefined;
  startup: StartupFn;
  /** RN-6: builds the in-process `ask_designer` MCP server, asking through the run that is going (claude-ask.ts). */
  askServer?: ((current: () => RunOptions["ask"] | undefined) => unknown) | undefined;
  /** Inspa's MCP server: its looking tools (look-tools.ts). */
  look?: LookServer | undefined;
  /** The MCP servers the person added (extra-servers.ts); a change of them needs a new session. */
  servers?: readonly ExtraServer[] | undefined;
  /** Called once, when the session starts, for the shared components it is primed with. */
  primer?: (() => SessionPrimer) | undefined;
  idleMs?: number | undefined;
  firstMessageMs?: number | undefined;
  onClosed?: (() => void) | undefined;
  /** The process could not start (#1701). Called once, before `onClosed`. */
  onStartFailed?: ((err: unknown) => void) | undefined;
}

type State = "starting" | "ready" | "busy" | "closed";

export class WarmClaudeSession {
  readonly cwd: string;
  readonly model: string | undefined;
  readonly effort: Effort | undefined;
  readonly provider: string | undefined;
  /** Which servers it was started with. */
  readonly servers: string;
  /** Settles when the process is up (or failed to start); never rejects. */
  readonly started: Promise<void>;
  private state: State = "starting";
  private warm: WarmQueryLike | undefined;
  private stream: WarmQueryStream | undefined;
  private messages: AsyncIterator<SdkMessage> | undefined;
  private readonly input = new PushStream<SdkUserMessage>();
  private guard: EditGuard | undefined;
  /** The `ask` of the run that is going (RN-6). */
  private ask: RunOptions["ask"] | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private startError: unknown;
  private edits = 0;
  /** The chat of the edits it has served (`EditTask.chat`). */
  private chat: string | undefined;
  /** The design tokens the first message listed, as a comparison key. */
  private primedTokens: string | undefined;
  private primer: SessionPrimer = {};
  /** Follow up on a run (#197): the runs (`RunOptions.runId`) this conversation carried out, so it holds them. */
  private readonly runIds = new Set<string>();
  /** `total_cost_usd` is cumulative over a streaming-input query; this is the last total seen. */
  private costSoFar = 0;
  private markClosed!: () => void;
  private readonly closedSignal = new Promise<void>((r) => (this.markClosed = r));

  constructor(private readonly o: WarmSessionOptions) {
    this.cwd = resolve(o.cwd);
    this.model = o.model;
    this.effort = o.effort;
    this.provider = o.provider;
    this.servers = extraKey(o.servers);
    const extra = claudeExtraServers(o.servers);
    const options: Record<string, unknown> = {
      cwd: o.cwd,
      permissionMode: "default",
      disallowedTools: [...DISALLOWED_TOOLS, ...extra.disallowedTools],
      ...toolOptionsFor(o.cwd, false),
      settingSources: ["project"],
      strictMcpConfig: true,
      canUseTool: async (toolName: string, input: Record<string, unknown>): Promise<ToolDecision> => this.permit(toolName, input),
      hooks: preToolUseHooks((toolName, input) => this.preToolUse(toolName, input)),
    };
    if (o.model) options.model = o.model;
    if (o.effort) options.effort = o.effort;
    if (o.env) options.env = o.env;
    if (o.servers?.length) options.env = { ...(o.env ?? process.env), ...extra.env };
    if (o.look || o.askServer || o.servers?.length)
      options.mcpServers = { ...(o.look ? claudeLookServer(o.look) : {}), ...extra.mcpServers, ...(o.askServer ? { inspa: o.askServer(() => this.ask) } : {}) };
    let starting: Promise<WarmQueryLike>;
    try {
      starting = o.startup({ options });
    } catch (err) {
      starting = Promise.reject(err);
    }
    this.started = starting.then(
      (warm) => {
        if (this.state === "closed") {
          closeQuietly(() => warm.close());
          return;
        }
        this.warm = warm;
        this.state = "ready";
        try {
          this.primer = o.primer?.() ?? {};
        } catch {
          this.primer = {}; // the first edit still lists its tokens
        }
        this.armIdle();
      },
      (err: unknown) => {
        this.startError = err;
        try {
          o.onStartFailed?.(err);
        } catch {
          /* only a note for the next edit */
        }
        this.close();
      },
    );
    this.armIdle(); // a start that never settles is given up on too
  }

  /** True while the session can take an edit (now, or once it has started). */
  get usable(): boolean {
    return (this.state === "starting" || this.state === "ready") && this.edits < MAX_WARM_EDITS;
  }

  /** True while an edit is running on it. */
  get busy(): boolean {
    return this.state === "busy";
  }

  /** How many edits it has served. */
  get served(): number {
    return this.edits;
  }

  /** Follow up on a run (#197): this conversation carried out run `runId`, so a follow-up to it can continue here. */
  ran(runId: string): boolean {
    return this.runIds.has(runId);
  }

  /** Its conversation is another chat's: an edit in `chat` can't go on in it. */
  otherChat(chat: string | undefined): boolean {
    return this.edits > 0 && this.chat !== chat;
  }

  /** The designer is still here (a new selection): push the idle shutdown back. */
  touch(): void {
    if (this.state !== "closed" && this.state !== "busy") this.armIdle();
  }

  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), this.o.idleMs ?? WARM_IDLE_MS);
    this.idleTimer.unref?.();
  }

  /** With no edit running, nothing may run. */
  private permit(toolName: string, input: Record<string, unknown>): ToolDecision {
    if (!this.guard) return { behavior: "deny", message: "No edit is running; do not use tools." };
    return this.guard.permit(toolName, input);
  }

  private preToolUse(toolName: string, input: Record<string, unknown>): string | undefined {
    if (!this.guard) return "No edit is running; do not use tools.";
    return this.guard.preToolUse(toolName, input);
  }

  /** The next message of the long-lived query; `done` once the session is closed. */
  private nextMessage(timeoutMs: number | undefined): Promise<IteratorResult<SdkMessage>> {
    const pending = this.messages!.next();
    pending.catch(() => undefined); // read below, or abandoned when the session closes
    const racers: Array<Promise<IteratorResult<SdkMessage>>> = [pending, this.closedSignal.then(() => ({ value: undefined, done: true as const }))];
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (timeoutMs !== undefined) {
      racers.push(
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`The warm agent did not answer within ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
          timer.unref?.();
        }),
      );
    }
    return Promise.race(racers).finally(() => timer && clearTimeout(timer));
  }

  /** Per-edit usage from a `result`: the tokens are per turn, the cost is the running total. */
  private usageOf(msg: SdkMessage): AgentUsage | undefined {
    const total = typeof msg.total_cost_usd === "number" && Number.isFinite(msg.total_cost_usd) ? msg.total_cost_usd : undefined;
    const cost = total === undefined ? undefined : Math.max(0, total - this.costSoFar);
    if (total !== undefined) this.costSoFar = Math.max(this.costSoFar, total);
    return claudeUsage({ ...msg, total_cost_usd: cost }, this.model);
  }

  /**
   * Run one edit as the next message of the session. Rejects with an `AbortError` on Stop, a
   * `ScopedRunIncomplete` when a scoped run hit its turn limit or was refused, a plain error
   * when an open run hit its turn limit, and a `WarmFailure` for anything else.
   */
  async run(task: EditTask, attempt: ModeAttempt, opts: RunOptions, limits: { maxTurns: number }): Promise<EditResult> {
    // Still starting (the designer sent right after selecting): wait for it, but not past a Stop.
    await new Promise<void>((done) => {
      const onStop = () => done();
      opts.signal?.addEventListener("abort", onStop, { once: true });
      void this.started.then(() => {
        opts.signal?.removeEventListener("abort", onStop);
        done();
      });
    });
    throwIfAborted(opts.signal);
    if (this.state !== "ready") throw new WarmFailure(this.startError ?? new Error("The warm agent is not available"), false);
    this.state = "busy";
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const emit = opts.onEvent ?? (() => {});
    const scope = attempt.mode === "scoped" && attempt.files ? toolScope(task, SCOPED_TOOLS, attempt.files) : undefined;
    let over = false;
    const guard = new EditGuard({
      cwd: opts.cwd,
      emit,
      stopped: () => over || !!opts.signal?.aborted,
      scope,
      servers: this.o.servers,
      beforeWrite: opts.beforeWrite,
      afterWrite: opts.afterWrite,
    });
    this.guard = guard;
    this.ask = opts.ask;
    const onAbort = () => this.close();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    let keep = false;
    try {
      if (!this.stream) {
        this.stream = this.warm!.query(this.input);
        this.messages = this.stream[Symbol.asyncIterator]();
      }
      const first = this.edits === 0;
      this.chat = task.chat;
      const tokensKey = JSON.stringify(task.context.tokens ?? []);
      const prompt: EditPromptOptions = {
        ...(scope ? { scopedFiles: scope.files } : {}),
        ...(attempt.retry ? { retry: attempt.retry } : {}),
        ...(first ? { primer: this.primer } : { followUp: { tokensChanged: tokensKey !== this.primedTokens } }),
      };
      // #197: a follow-up to a run this conversation carried out: the parent is already in it, so its history
      // (`followUpHistory`) is not sent again. A follow-up to any other run gets it as usual.
      const context = followUpContext("claude", { alive: !!task.followsRun && this.ran(task.followsRun), tokensChanged: tokensKey !== this.primedTokens });
      const sent: EditTask = context.kind === "warm" && task.history ? { ...task, history: undefined } : task;
      if (first || tokensKey !== this.primedTokens) this.primedTokens = tokensKey;
      this.edits++;
      const message = claudeUserMessage(sent, prompt);
      // #1701: where the start of the run goes. `turn` is this edit's number in the kept-alive session.
      const marks = new StartMarks({ onMark: opts.onMark, turn: this.edits, warm: true });
      if (opts.onMark) {
        const chars = message.message.content.reduce((n, b) => n + (b.type === "text" ? b.text.length : 0), 0);
        marks.prompt(chars, scope?.files.length, task.images?.length);
      }
      this.input.push(message);
      emit({ type: "status", message: `Claude: working on ${formatSourceLabel(task.context.target)}` });

      let summary = "";
      let usage: AgentUsage | undefined;
      let turns = 0;
      let heard = false;
      for (;;) {
        const next = await this.nextMessage(heard ? undefined : (this.o.firstMessageMs ?? WARM_FIRST_MESSAGE_MS));
        if (next.done) throw new Error("The warm agent ended before it answered");
        heard = true;
        const msg = next.value;
        marks.see(msg);
        guard.see(msg); // #1780: where each write tool call begins and ends
        if (msg.type === "assistant") {
          let usedTool = false;
          for (const block of msg.message?.content ?? []) {
            if (block.type === "text" && block.text) emit({ type: "text", message: block.text });
            if (block.type === "tool_use" && block.name) {
              usedTool = true;
              emit({ type: "tool", tool: block.name, message: describeTool(block.name, block.input, opts.cwd) });
            }
          }
          // The turn limit is counted here, per edit: the SDK's `maxTurns` is one number for the whole query.
          if (usedTool && ++turns > limits.maxTurns) throw new TurnLimit(limits.maxTurns, usage);
        } else if (msg.type === "result") {
          usage = this.usageOf(msg);
          if (msg.subtype === "success") {
            summary = msg.result ?? "";
            break;
          }
          if (msg.subtype === "error_max_turns") throw new TurnLimit(limits.maxTurns, usage);
          throw new Error(`Claude run failed (${msg.subtype ?? "error"}): ${(msg.errors ?? []).join("; ")}`);
        }
      }
      keep = true;
      if (scope && guard.changed.size === 0 && guard.refused.length && !summary.includes(WIDER_MARKER)) {
        throw new ScopedRunIncomplete(`it was refused ${guard.refused[0]}`, [], usage);
      }
      const reply = splitHeadline(summary);
      if (opts.runId) this.runIds.add(opts.runId);
      return {
        changedFiles: [...guard.changed].sort(),
        announced: true, // every write goes through the guard first (#1592)
        summary: reply.summary || "Claude finished without a summary.",
        ...(reply.headline ? { headline: reply.headline } : {}),
        ...(usage ? { usage } : {}),
        warm: true,
      };
    } catch (err) {
      throwIfAborted(opts.signal);
      if (err instanceof ScopedRunIncomplete) throw err;
      if (err instanceof TurnLimit) {
        if (scope) throw new ScopedRunIncomplete(`it hit the limit of ${err.limit} turns`, [...guard.changed].sort(), err.usage);
        throw new Error(`Claude run failed (error_max_turns): stopped after ${err.limit} turns`, { cause: err });
      }
      throw new WarmFailure(err, guard.changed.size > 0);
    } finally {
      over = true;
      this.guard = undefined;
      this.ask = undefined;
      opts.signal?.removeEventListener("abort", onAbort);
      if (keep && this.state === "busy" && this.edits < MAX_WARM_EDITS) {
        this.state = "ready";
        this.armIdle();
      } else this.close();
    }
  }

  /** Stop the process and free everything. Safe to call twice. */
  close(): void {
    if (this.state === "closed") return;
    this.state = "closed";
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.input.end();
    const { stream, warm } = this;
    if (stream) closeQuietly(() => stream.close?.());
    else if (warm) closeQuietly(() => warm.close());
    this.markClosed();
    this.o.onClosed?.();
  }

  get closed(): boolean {
    return this.state === "closed";
  }
}

class TurnLimit extends Error {
  constructor(
    readonly limit: number,
    readonly usage: AgentUsage | undefined,
  ) {
    super(`stopped after ${limit} turns`);
  }
}

function closeQuietly(fn: () => void): void {
  try {
    fn();
  } catch {
    /* already gone */
  }
}

/** The warm sessions of this process: at most one per project folder. */
export class WarmPool {
  private readonly sessions = new Map<string, WarmClaudeSession>();
  /** Why the last warm agent of a folder could not start (#1701), until an edit has been told or a warm agent served one. */
  private readonly startFailures = new Map<string, string>();
  private exitHooked = false;

  /**
   * Make sure a warm session for `cwd` on `model` is starting or ready. An existing one is
   * kept (and its idle shutdown pushed back); one on another model is replaced.
   */
  prepare(o: Omit<WarmSessionOptions, "onClosed" | "onStartFailed">): WarmClaudeSession {
    const key = resolve(o.cwd);
    const existing = this.sessions.get(key);
    // Never touch a session an edit is running on (the designer selected something else meanwhile).
    if (existing?.busy) return existing;
    if (
      existing?.usable &&
      existing.model === o.model &&
      existing.effort === o.effort &&
      existing.provider === o.provider &&
      existing.servers === extraKey(o.servers)
    ) {
      existing.touch();
      return existing;
    }
    existing?.close();
    const session: WarmClaudeSession = new WarmClaudeSession({
      ...o,
      onClosed: () => {
        if (this.sessions.get(key) === session) this.sessions.delete(key);
      },
      onStartFailed: (err) => this.startFailures.set(key, oneLine(err)),
    });
    if (!session.closed) this.sessions.set(key, session);
    if (!this.exitHooked) {
      this.exitHooked = true;
      // The Claude Code process is a child of this one: never leave it behind.
      process.once("exit", () => this.closeAll());
    }
    return session;
  }

  /**
   * The session that can serve an edit in `cwd` on `model` through `provider` (#241), if any. One on
   * another model or provider, or that holds another chat's conversation, is closed.
   */
  take(cwd: string, model: string | undefined, provider?: string, chat?: string, servers = "", effort?: Effort): WarmClaudeSession | undefined {
    const session = this.sessions.get(resolve(cwd));
    if (!session || session.busy) return undefined;
    if (
      !session.usable ||
      session.model !== model ||
      session.effort !== effort ||
      session.provider !== provider ||
      session.servers !== servers ||
      session.otherChat(chat)
    ) {
      session.close();
      return undefined;
    }
    this.startFailures.delete(resolve(cwd)); // an older failure is not why this edit ran as it did
    return session;
  }

  /**
   * Follow up on a run (#197): the warm session of `cwd` that carried out run `runId` is still alive, so a follow-up
   * to it continues that conversation (`followUpContext`'s `warm`) rather than resending the run as history.
   */
  ran(cwd: string, runId: string): boolean {
    const session = this.sessions.get(resolve(cwd));
    return !!session && !session.closed && session.ran(runId);
  }

  /**
   * Why the warm agent of `cwd` could not start (#1701), for the edit that now runs cold because of it:
   * one line, told once. Undefined when no start failed since the last time it was asked.
   */
  startFailure(cwd: string): string | undefined {
    const key = resolve(cwd);
    const why = this.startFailures.get(key);
    this.startFailures.delete(key);
    return why;
  }

  closeAll(): void {
    for (const s of [...this.sessions.values()]) s.close();
    this.sessions.clear();
    this.startFailures.clear();
  }

  get size(): number {
    return this.sessions.size;
  }
}

/** An error as one short line, for a progress message. */
function oneLine(err: unknown): string {
  const text = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim();
  return text.length > 160 ? `${text.slice(0, 157)}...` : text || "no reason given";
}

/** The pool `ClaudeAgent` uses unless it is given another one. */
export const defaultWarmPool = new WarmPool();

/** Shut down every warm agent of this process (Inspa is stopping). */
export function closeWarmAgents(): void {
  defaultWarmPool.closeAll();
}
