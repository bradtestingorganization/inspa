import { describe, expect, it } from "vitest";
import { AgentError, classifyAgentError, toAgentError, type AgentErrorKind, type AgentProvider } from "./errors.js";

/** Realistic failure text per provider and kind (#1222), as the SDKs/CLIs and our adapters word them. */
const CASES: Array<[AgentProvider, AgentErrorKind, string]> = [
  // Claude (Agent SDK / Claude Code)
  ["claude", "not-installed", "Inspa could not load @anthropic-ai/claude-agent-sdk, which ships with Inspa; its install looks incomplete."],
  [
    "claude",
    "not-installed",
    "Claude Code executable not found at /x/node_modules/@anthropic-ai/claude-agent-sdk/cli.js. Is options.pathToClaudeCodeExecutable set?",
  ],
  // #1390: what the SDK says in the desktop build (installed with --omit=optional), reproduced on the bundle layout.
  [
    "claude",
    "not-installed",
    "Native CLI binary for linux-x64 not found. Reinstall @anthropic-ai/claude-agent-sdk without --omit=optional, or set options.pathToClaudeCodeExecutable.",
  ],
  ["claude", "auth", "Claude run failed (error_during_execution): Invalid API key · Please run /login"],
  ["claude", "auth", 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}'],
  ["claude", "rate-limited", "Claude run failed (error_during_execution): Claude AI usage limit reached|1762790400"],
  ["claude", "rate-limited", 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of requests has exceeded your rate limit"}}'],
  ["claude", "no-credit", "Credit balance is too low"],
  ["claude", "offline", "API Error: Unable to connect to API (ENOTFOUND)"],
  ["claude", "offline", "Claude run failed: API Error: Connection error."],
  ["claude", "model-unavailable", "There's an issue with the selected model (claude-nope). It may not exist or you may not have access to it."],
  ["claude", "other", "Claude run failed (error_max_turns): "],
  // OpenAI Codex (SDK + CLI)
  ["openai", "not-installed", "Unable to locate Codex CLI binaries. Ensure @openai/codex is installed."],
  ["openai", "not-installed", "spawn /x/codex ENOENT"],
  ["openai", "auth", "OpenAI Codex run failed: unexpected status 401 Unauthorized: Missing bearer or basic authentication in header"],
  ["openai", "auth", "OpenAI Codex run failed: Not logged in. Run `codex login` or set CODEX_API_KEY."],
  ["openai", "rate-limited", "OpenAI Codex run failed: You've hit your usage limit. Upgrade to Pro or try again in 2 hours."],
  ["openai", "rate-limited", "OpenAI Codex run failed: exceeded retry limit, last status: 429 Too Many Requests"],
  ["openai", "model-unavailable", "OpenAI Codex run failed: The model `gpt-9` does not exist or you do not have access to it."],
  ["openai", "model-unavailable", "OpenAI Codex run failed: model not found"],
  ["openai", "other", "OpenAI Codex changed ../evil.ts, which is outside the project (/x); refusing the result."],
  ["openai", "no-credit", "OpenAI Codex run failed: insufficient_quota: You exceeded your current quota"],
  ["openai", "offline", "OpenAI Codex run failed: stream disconnected before completion: error sending request"],
  // Cursor CLI
  ["cursor", "not-installed", "The Cursor CLI (cursor-agent or agent) is not installed or not on PATH."],
  ["cursor", "auth", "Cursor run failed: the CLI exited with code 1: Error: Authentication required. Please run 'agent login' first."],
  ["cursor", "auth", "Cursor run failed: the CLI exited with code 1: Invalid API key provided"],
  ["cursor", "rate-limited", "Cursor run failed: quota exceeded"],
  ["cursor", "rate-limited", "Cursor run failed: You've hit your usage limit for this billing cycle."],
  ["cursor", "model-unavailable", "Cursor run failed: the CLI exited with code 1: Cannot use this model: gpt-9. Available models: auto, sonnet-4.5"],
  ["cursor", "model-unavailable", "Cursor run failed: the CLI exited with code 2: boom: model not found."],
  ["cursor", "other", "Cursor run timed out after 600s; stopped it."],
];

describe("classifyAgentError (#1222)", () => {
  it.each(CASES)("%s: %s ← %s", (provider, kind, text) => {
    const got = classifyAgentError(provider, text);
    expect(got.kind).toBe(kind);
    if (kind === "other") expect(got.hint).toBeUndefined();
    else expect(got.hint).toMatch(/\S/);
  });

  it("gives each provider its own fix", () => {
    expect(classifyAgentError("claude", "Please run /login").hint).toBe("You are signed out of Claude Code. Sign in, then try again.");
    expect(classifyAgentError("openai", "401 Unauthorized").hint).toBe("You are signed out of Codex. Sign in, then try again.");
    expect(classifyAgentError("cursor", "401 Unauthorized").hint).toMatch(/signed out of Cursor/);
    expect(classifyAgentError("cursor", "not installed").hint).toMatch(/cursor\.com\/install/);
  });

  it("never tells a designer to run npm ci (#1390): Claude Code's fix is Get Claude Code", () => {
    for (const p of ["claude", "openai", "cursor"] as const) expect(classifyAgentError(p, "not installed").hint).not.toMatch(/npm ci/);
    expect(classifyAgentError("claude", "Native CLI binary for darwin-arm64 not found.").hint).toMatch(/Get Claude Code/);
  });

  it("reads an error's cause and ENOENT code", () => {
    const enoent = Object.assign(new Error("spawn failed"), { code: "ENOENT" });
    expect(classifyAgentError("cursor", new Error("could not start", { cause: enoent })).kind).toBe("not-installed");
  });
});

describe("toAgentError", () => {
  it("keeps the message and cause, and passes AbortError and AgentError through", () => {
    const raw = new Error("Not logged in");
    const wrapped = toAgentError("openai", raw) as AgentError;
    expect(wrapped).toBeInstanceOf(AgentError);
    expect(wrapped).toMatchObject({ message: "Not logged in", kind: "auth", provider: "openai", cause: raw });
    expect(toAgentError("claude", wrapped)).toBe(wrapped);
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(toAgentError("claude", abort)).toBe(abort);
  });
});
