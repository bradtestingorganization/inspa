/**
 * The agent types `@inspa/agents` holds so far (#200, part 1). The rest of the adapter interface is still in
 * `@inspa/core` (src/agent/types.ts) until the adapters move (part 2).
 */
/**
 * What an agent's write will leave in a file (#1780, `RunOptions.beforeWrite`). Compared with line
 * endings made `\n` and trailing newlines left out, so an editor's or a tool's newline handling does
 * not make the agent's own text look like someone else's.
 */
export interface WriteExpectation {
  /** The whole text. */
  text?: string;
  /** Or its SHA-256, hex, of the text compared as above. */
  hash?: string;
  /** The text the expectation was worked out from (an edit applied to it): dropped when the file no longer holds it. */
  base?: string;
  /**
   * The write's tool call may go on changing the file after it (its hooks: a formatter), and the
   * adapter calls `RunOptions.afterWrite(file)` once it has finished. Texts after the expected one
   * and before that call are the agent's. Without it, the expected text ends the agent's write.
   */
  hooks?: boolean;
}

/** Tokens and cost of one agent run (or a sum of runs, see `sumUsage`) (#995). */
export interface AgentUsage {
  /** Adapter name, e.g. `claude`, `openai`, `cursor`, `fake` (`a+b` for a mixed sum). */
  provider: string;
  /** The model, when known. */
  model?: string;
  /** Input tokens, prompt-cache reads and writes included. */
  inputTokens?: number;
  outputTokens?: number;
  /** Dollars, only when the provider reports it (Claude does; Codex and Cursor don't). */
  costUsd?: number;
}
