/**
 * The subset of the Claude Agent SDK's message shapes that the Claude adapter reads and sends (#200, part 2: moved
 * byte-identical from core's src/agent/claude-tools.ts, which re-exports them). Declared here, not imported from the
 * SDK, so the pure parts of the adapter (claude-marks.ts) and their tests need no SDK.
 */

/** One user message for the SDK's streaming input (an Anthropic Messages API user message). */
export interface SdkUserMessage {
  type: "user";
  message: { role: "user"; content: ClaudeContentBlock[] };
  parent_tool_use_id: null;
}

export type ClaudeContentBlock = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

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
  message?: {
    content?: Array<{ type: string; text?: string; name?: string; input?: Record<string, unknown>; id?: string; tool_use_id?: string }>;
    usage?: unknown;
  };
}

/** The subset of the SDK's `query()` that ClaudeAgent uses. */
export type QueryFn = (params: { prompt: string | AsyncIterable<SdkUserMessage>; options: Record<string, unknown> }) => AsyncIterable<SdkMessage>;
