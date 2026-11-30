/**
 * The marks of a Claude run's start (#1701): turns the SDK's messages into the `AgentMark`s that
 * `RunOptions.onMark` takes, the same way for a cold `query()` and for one message of a warm
 * session, so their timings can be compared column by column.
 *
 * What is read, all from messages the SDK sends anyway (nothing extra is asked of it):
 *  - `system` / `init`, which Claude Code emits at the start of each turn: the process is up and
 *    signed in and has taken the request. Its `session_id` identifies the process's session.
 *  - the first `assistant` message of the edit: the model's first output. Its `message.usage` is
 *    what that first model call was sent, with the part read from the prompt cache.
 *  - `result`: `time_to_request_ms`, `ttft_ms`, `duration_api_ms` and `num_turns` when Claude Code
 *    reports them. The first two are not described in the SDK's types, so they are passed on only
 *    when they are plain numbers, and never relied on.
 *
 * Pure apart from the callback, so it is unit-tested without the SDK.
 */
import { sendMark, type AgentMark } from "./adapter.js";
import type { SdkMessage } from "./claude-sdk.js";

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

/** The first 8 characters of a session id: enough to tell two sessions apart in a table. */
export function shortSession(id: unknown): string | undefined {
  if (typeof id !== "string") return undefined;
  const s = id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8);
  return s || undefined;
}

/** What the first model call was sent, from an `assistant` message's `usage`. */
export function contextOf(usage: unknown): { contextTokens?: number; cacheReadTokens?: number } {
  if (!usage || typeof usage !== "object") return {};
  const u = usage as Record<string, unknown>;
  const parts = [num(u.input_tokens), num(u.cache_creation_input_tokens), num(u.cache_read_input_tokens)].filter((n): n is number => n !== undefined);
  const read = num(u.cache_read_input_tokens);
  return {
    ...(parts.length ? { contextTokens: parts.reduce((a, b) => a + b, 0) } : {}),
    ...(read !== undefined ? { cacheReadTokens: read } : {}),
  };
}

export interface StartMarksOptions {
  /** `RunOptions.onMark` of the edit; without it nothing is done. */
  onMark: ((mark: AgentMark) => void) | undefined;
  /** The number of this request in the agent's session: 1 for a cold run and for a warm session's first edit. */
  turn: number;
  /** The run is a message of an agent that was kept alive. */
  warm: boolean;
}

/** One per attempt of an edit. Feed it every message of the run with `see`. */
export class StartMarks {
  private ready = false;
  private output = false;
  private reported = false;

  constructor(private readonly o: StartMarksOptions) {}

  private mark(m: AgentMark): void {
    sendMark(this.o, m);
  }

  /** The prompt Inspa hands the agent for this attempt. */
  prompt(chars: number, files: number | undefined, images: number | undefined): void {
    this.mark({ type: "prompt", chars, ...(files ? { files } : {}), ...(images ? { images } : {}) });
  }

  see(msg: SdkMessage): void {
    if (!this.o.onMark) return;
    if (msg.type === "system" && msg.subtype === "init") {
      if (this.ready) return;
      this.ready = true;
      const session = shortSession(msg.session_id);
      this.mark({ type: "ready", ...(session ? { session } : {}), turn: this.o.turn, ...(this.o.warm ? { warm: true } : {}) });
    } else if (msg.type === "assistant") {
      if (this.output) return;
      this.output = true;
      this.mark({ type: "first-output", ...contextOf(msg.message?.usage) });
    } else if (msg.type === "result") {
      if (this.reported) return;
      this.reported = true;
      const requestMs = num(msg.time_to_request_ms);
      const ttftMs = num(msg.ttft_ms);
      const apiMs = num(msg.duration_api_ms);
      const turns = num(msg.num_turns);
      if (requestMs === undefined && ttftMs === undefined && apiMs === undefined && turns === undefined) return;
      this.mark({
        type: "report",
        ...(requestMs !== undefined ? { requestMs } : {}),
        ...(ttftMs !== undefined ? { ttftMs } : {}),
        ...(apiMs !== undefined ? { apiMs } : {}),
        ...(turns !== undefined ? { turns } : {}),
      });
    }
  }
}
