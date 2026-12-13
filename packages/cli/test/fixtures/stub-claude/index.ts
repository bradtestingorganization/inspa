/**
 * The stub `claude` (#1806) for tests and e2e specs (the editor's Sign in, #1933, reuses it): not signed in until its
 * own `claude auth login` runs, then signed in, through Claude Code's own credentials file in `configDir`. POSIX only
 * (it is a `#!/usr/bin/env node` script the daemon spawns with no shell).
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** The stub's path: give it to the daemon as `INSPA_AGENT_LOGIN_BIN`. */
export const STUB_CLAUDE_BIN = fileURLToPath(new URL("./claude", import.meta.url));

/**
 * The env for a daemon whose agent is Claude Code, signed out in `configDir`, whose login is the stub. Clears the ways
 * Claude Code is signed in without a login, so the machine running the test never leaks in.
 */
export function stubClaudeEnv(configDir: string, extra: { delayMs?: number; fail?: boolean; log?: string } = {}): NodeJS.ProcessEnv {
  return {
    INSPA_AGENT: "claude",
    INSPA_AGENT_LOGIN_BIN: STUB_CLAUDE_BIN,
    CLAUDE_CONFIG_DIR: configDir,
    ANTHROPIC_API_KEY: "",
    CLAUDE_CODE_OAUTH_TOKEN: "",
    CLAUDE_CODE_USE_BEDROCK: "",
    CLAUDE_CODE_USE_VERTEX: "",
    ...(extra.delayMs ? { STUB_CLAUDE_LOGIN_DELAY_MS: String(extra.delayMs) } : {}),
    ...(extra.fail ? { STUB_CLAUDE_LOGIN_FAIL: "1" } : {}),
    ...(extra.log ? { STUB_CLAUDE_LOG: extra.log } : {}),
  };
}

/** The folder holding the stub: put it first on PATH and a prompt's run starts the stub too (it then fails: no agent). */
export const STUB_CLAUDE_DIR = dirname(STUB_CLAUDE_BIN);
