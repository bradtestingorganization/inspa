/**
 * Agent errors (#1222): the common, fixable ways an agent run fails (CLI not installed, not
 * signed in, rate or usage limit, unknown model), classified the same way for Claude, Codex
 * (`openai`) and Cursor, each with a one-line fix the UI shows under the failure.
 *
 * The adapters keep their own messages; `toAgentError` only adds a `kind` and a `hint`.
 * Classification is pure text matching, so it is table-tested without running any agent.
 */

export type AgentErrorKind = "not-installed" | "auth" | "no-credit" | "rate-limited" | "model-unavailable" | "offline" | "other";

/** The providers with a real adapter (the fake agent never needs a hint). */
export type AgentProvider = "claude" | "openai" | "cursor";

export const CURSOR_INSTALL_HINT =
  "Install the Cursor CLI: `curl https://cursor.com/install -fsS | bash` (see https://cursor.com/cli); then `cursor-agent login`.";

/**
 * Claude Code isn't on this computer (#1390): the desktop build ships without it, so the fix is the one-click
 * "Get Claude Code" in setup (agent-fetch.ts) or the designer's own install, never a developer command.
 */
export const CLAUDE_INSTALL_HINT =
  "Claude Code isn't installed on this computer. Choose Get Claude Code to download it, or install it from https://claude.com/claude-code, then try again.";

export const CODEX_INSTALL_HINT = "The Codex CLI isn't installed on this computer. Install it (see https://developers.openai.com/codex/cli), then try again.";

const OFFLINE_HINT = "The agent couldn't be reached. Check your internet connection, then try again.";

const HINTS: Record<AgentProvider, Record<Exclude<AgentErrorKind, "other">, string>> = {
  claude: {
    "not-installed": CLAUDE_INSTALL_HINT,
    auth: "Sign in to Claude Code: run `claude` and type /login (or set ANTHROPIC_API_KEY), then try again.",
    "no-credit": "Your Claude account is out of credit. Add credit, or use another agent, then try again.",
    offline: OFFLINE_HINT,
    "rate-limited": "Claude's rate or usage limit is reached; wait a few minutes (or check your plan), then try again.",
    "model-unavailable": "That Claude model isn't available to you; pick another model (or the default) in Settings.",
  },
  openai: {
    "not-installed": CODEX_INSTALL_HINT,
    auth: "Sign in to Codex: run `npx codex login` (or set OPENAI_API_KEY), then try again.",
    "no-credit": "Your OpenAI account is out of credit. Add credit, or use another agent, then try again.",
    offline: OFFLINE_HINT,
    "rate-limited": "OpenAI's rate or usage limit is reached; wait a few minutes (or check your plan), then try again.",
    "model-unavailable": "That OpenAI model isn't available to you; pick another model (or `default`) in Settings.",
  },
  cursor: {
    "not-installed": CURSOR_INSTALL_HINT,
    auth: "Sign in with `cursor-agent login` (or set CURSOR_API_KEY), then try again.",
    "no-credit": "Your Cursor account is out of credit. Add credit, or use another agent, then try again.",
    offline: OFFLINE_HINT,
    "rate-limited": "Cursor's rate or usage limit is reached; wait a few minutes (or check your plan), then try again.",
    "model-unavailable": "That Cursor model isn't available to you; pick another model (or `default`) in Settings.",
  },
};

/** Checked in this order; the first match wins. Shared patterns first, then each provider's own. */
const PATTERNS: Array<{ kind: Exclude<AgentErrorKind, "other">; any: RegExp[]; only?: Partial<Record<AgentProvider, RegExp[]>> }> = [
  {
    kind: "not-installed",
    any: [/\bENOENT\b/, /not installed/i, /not on PATH/i, /command not found/i, /could not load @/i, /install looks incomplete/i],
    only: {
      // #1390: the SDK installed with --omit=optional (the desktop build) says "Native CLI binary for <os>-<arch> not found".
      claude: [/Claude Code (executable|native binary) not found/i, /Native CLI binary for [\w-]+ not found/i],
      openai: [/Unable to locate Codex CLI/i, /codex(-\w+)?: not found/i],
    },
  },
  {
    kind: "model-unavailable",
    any: [
      /\b(unknown|invalid|unsupported) model\b/i,
      /\bmodel\b[^.\n]{0,80}\b(does not exist|not found|not available|is not supported|isn't supported|unavailable)/i,
      /\bmodel_not_found\b/i,
    ],
    only: {
      claude: [/issue with the selected model/i],
      cursor: [/Cannot use this model/i],
    },
  },
  {
    kind: "auth",
    any: [
      /\bnot (logged|signed) in\b/i,
      /authenticat(ion|e) (required|failed|error)/i,
      /\bauthentication_error\b/i,
      /\bunauthori[sz]ed\b/i,
      /\b401\b/,
      /invalid (api|x-api)[ -]?key/i,
      /incorrect api key/i,
      /\b(run|use) [`'"]?\/?[\w-]*\s?login\b/i,
      /token (has )?expired/i,
    ],
  },
  {
    kind: "no-credit",
    any: [
      /credit balance/i,
      /insufficient[_ ](?:quota|credits?|funds)/i,
      /out of credits?/i,
      /\bbilling_(?:error|not_active|hard_limit)/i,
      /payment required/i,
      /insufficient balance/i,
      /balance is empty/i,
      /requires more credits/i,
    ],
  },
  {
    kind: "rate-limited",
    any: [/rate[ _-]?limit/i, /\b429\b/, /too many requests/i, /\bquota\b/i, /usage limit/i, /\boverloaded\b/i],
  },
  {
    kind: "offline",
    any: [
      /\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ECONNREFUSED|ECONNRESET|ETIMEDOUT)\b/,
      /\bfetch failed\b/i,
      /(?:connection|network) error/i,
      /unable to connect to (?:the )?API/i,
      /(?:could not|couldn't|failed to) (?:resolve host|connect to)/i,
      /stream disconnected before completion/i,
    ],
  },
];

/** The text to classify: the message plus any `cause` chain and an `ENOENT` code. */
function textOf(err: unknown): string {
  const parts: string[] = [];
  let e: unknown = err;
  for (let i = 0; i < 4 && e !== undefined && e !== null; i++) {
    if (typeof e === "string") {
      parts.push(e);
      break;
    }
    if (e instanceof Error) {
      parts.push(e.message);
      const code = (e as NodeJS.ErrnoException).code;
      if (typeof code === "string") parts.push(code);
      e = e.cause;
    } else {
      parts.push(String(e));
      break;
    }
  }
  return parts.join("\n");
}

/** Classify a failure (an error, or raw stderr/message text) from `provider`. Pure. */
/** What a message that failed because the agent is signed out says: the editor opens signing in with it. */
export const signedOutHint = (provider: AgentProvider): string =>
  `You are signed out of ${{ claude: "Claude Code", openai: "Codex", cursor: "Cursor" }[provider]}. Sign in, then try again.`;

/** How to sign in from a terminal: `inspa doctor` and `GET /api/setup` say it (#1633). */
export function signInHint(provider: AgentProvider): string {
  return HINTS[provider].auth;
}

export function classifyAgentError(provider: AgentProvider, err: unknown): { kind: AgentErrorKind; hint?: string } {
  const text = textOf(err);
  for (const p of PATTERNS) {
    const res = [...p.any, ...(p.only?.[provider] ?? [])];
    if (res.some((re) => re.test(text))) return { kind: p.kind, hint: p.kind === "auth" ? signedOutHint(provider) : HINTS[provider][p.kind] };
  }
  return { kind: "other" };
}

/** A classified agent failure. `message` is the adapter's own message, unchanged. */
export class AgentError extends Error {
  override readonly name = "AgentError";
  constructor(
    message: string,
    readonly kind: AgentErrorKind,
    readonly provider: AgentProvider,
    readonly hint?: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/**
 * Wrap a failure from `provider` as an `AgentError`. An `AbortError` (the designer pressed
 * Stop) and an error that already is an `AgentError` pass through unchanged.
 */
export function toAgentError(provider: AgentProvider, err: unknown): unknown {
  if (err instanceof AgentError) return err;
  if (err instanceof Error && err.name === "AbortError") return err;
  const { kind, hint } = classifyAgentError(provider, err);
  const message = err instanceof Error ? err.message : String(err);
  return new AgentError(message, kind, provider, hint, { cause: err });
}

/**
 * A failure of a run on a model service (model-services.ts): the same kinds as Claude's, with what to do about it at that
 * service. `say` takes the key out of what the service said.
 */
export function toServiceError(name: string, say: (text: string) => string, err: unknown): unknown {
  const e = toAgentError("claude", err);
  if (!(e instanceof AgentError)) return e;
  const hints: Partial<Record<AgentErrorKind, string>> = {
    // The editor opens signing in on these first words.
    auth: `You are signed out of ${name}. Add your key again, then try again.`,
    "no-credit": `Your ${name} account is out of credit. Add credit there, or use another agent, then try again.`,
    "rate-limited": `${name}'s limit is reached; wait a few minutes (or check your plan), then try again.`,
    "model-unavailable": `${name} doesn't offer that model to you now; pick another one.`,
  };
  const hint = hints[e.kind] ?? e.hint;
  // No `cause`: it may hold the reply as it came.
  return new AgentError(say(e.message), e.kind, "claude", hint);
}

/** Run `fn`, rethrowing any failure through `toAgentError`. */
export async function withAgentErrors<T>(provider: AgentProvider, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toAgentError(provider, err);
  }
}
