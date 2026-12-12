/**
 * Sign the agent in from the editor (#1442, PM-Specs-ON › ON-4; research onboarding.md §5): inspa drives the user's
 * own agent with its own login, or hands the agent the user's API key to store. inspa never mints, stores or proxies
 * tokens, and never writes the key anywhere:
 *  - a browser login runs the agent's own command (`claude auth login`, `codex login`); the agent writes its own
 *    credentials, and `GET /api/setup` (setup.ts, read from the agent's files on every request) then reports signed in.
 *  - an API key goes to the agent on its stdin only (`codex login --with-api-key`), never in argv or the environment,
 *    so it can't show in a process list; anything the agent prints is scrubbed of it before it reaches an event or a
 *    reply. Claude Code has no command that stores a key it is given, so for it a key is refused (400) with the fix.
 *  - the fake agent's "login" is the stub tests use: it clears the fake's signed-out fail file (setup.ts `signInInfo`).
 * Progress goes out as `agent.signin` events (`@inspa/protocol`); one login at a time.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { rmSync } from "node:fs";
import { selectedAgent } from "@inspa/core";
import type { AgentSignInEvent, AgentSignInResult } from "@inspa/protocol";

/** Why a sign-in was refused before anything ran: the HTTP status and one line. */
export class SignInRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** One run of the agent's login command: its exit code and what it printed. Tests pass a stub. */
export type LoginRunner = (
  cmd: { bin: string; args: string[]; stdin?: string },
  onLine: (line: string) => void,
  /** Aborted when the login took too long: the login is stopped. */
  signal?: AbortSignal,
) => Promise<{ code: number | null }>;

export interface AgentSignInOptions {
  env: NodeJS.ProcessEnv;
  /** The sign-in status now (setup.ts `signInInfo`), read after the login ends. */
  status: () => { signedIn: boolean; message: string; fix?: string } | null;
  /** Where progress goes (the event bus). */
  publish: (event: AgentSignInEvent) => void;
  /** Runs the login command (default: spawn it, no shell). */
  run?: LoginRunner;
  /** How long a login may take before it is stopped (default 10 minutes: a person is signing in in a browser). */
  timeoutMs?: number;
}

/** The selected agent's login command, or why there is none. */
export function loginCommand(
  agent: string,
  apiKey: string | undefined,
  env: NodeJS.ProcessEnv,
): { bin: string; args: string[]; stdin?: string } | { fake: true } {
  // INSPA_AGENT_LOGIN_BIN: the agent's command to log in with (a bundled or stub agent); default the one on PATH.
  const override = env.INSPA_AGENT_LOGIN_BIN?.trim();
  if (agent === "claude") {
    if (apiKey !== undefined) {
      throw new SignInRefused(400, "Claude Code takes a key only from ANTHROPIC_API_KEY. Use Sign in to sign in with your Claude account.");
    }
    return { bin: override || "claude", args: ["auth", "login"] };
  }
  if (agent === "openai") {
    return apiKey !== undefined
      ? { bin: override || "codex", args: ["login", "--with-api-key"], stdin: `${apiKey}\n` }
      : { bin: override || "codex", args: ["login"] };
  }
  if (agent === "fake") return { fake: true };
  throw new SignInRefused(409, `${agent} has no sign-in inspa can run.`);
}

/** Spawn the login with no shell; stdout and stderr line by line; stdin closed after the key (if any). */
export const spawnLogin: LoginRunner = (cmd, onLine, signal) =>
  new Promise((resolve) => {
    let child;
    try {
      child = nodeSpawn(cmd.bin, cmd.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...(signal ? { signal } : {}) });
    } catch (e) {
      onLine((e as Error).message);
      resolve({ code: null });
      return;
    }
    let buf = "";
    const feed = (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let at;
      while ((at = buf.indexOf("\n")) >= 0) {
        onLine(buf.slice(0, at));
        buf = buf.slice(at + 1);
      }
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", feed);
    child.on("error", (e) => {
      onLine(e.message);
      resolve({ code: null });
    });
    child.on("close", (code) => {
      if (buf) onLine(buf);
      resolve({ code });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(cmd.stdin ?? "");
  });

/** `text` with every occurrence of the key replaced, so nothing the agent prints can carry it on. */
export function scrub(text: string, apiKey: string | undefined): string {
  if (!apiKey) return text;
  return text.split(apiKey).join("[key]");
}

const URL_RE = /https:\/\/[^\s"'<>]+/;

export interface AgentSignIn {
  /** Run the agent's login (or hand it the key) and resolve with the sign-in status afterwards. */
  signIn(agent: string, input: { apiKey?: string }): Promise<AgentSignInResult>;
}

export function createAgentSignIn(opts: AgentSignInOptions): AgentSignIn {
  const run = opts.run ?? spawnLogin;
  const timeoutMs = opts.timeoutMs ?? 10 * 60_000;
  let busy = false;

  const result = (): AgentSignInResult => {
    const s = opts.status();
    // An agent that needs no sign-in is signed in.
    return s ? { signedIn: s.signedIn, message: s.message, ...(s.fix ? { fix: s.fix } : {}) } : { signedIn: true, message: "Signed in." };
  };

  return {
    async signIn(agent, input) {
      const selected = selectedAgent(opts.env);
      if (agent !== selected) throw new SignInRefused(409, `The agent in use is ${selected}, not ${agent}.`);
      const apiKey = input.apiKey?.trim() || undefined;
      const cmd = loginCommand(agent, apiKey, opts.env);
      if (busy) throw new SignInRefused(409, "A sign-in is already running.");
      busy = true;
      opts.publish({ type: "agent.signin", agent, state: "started" });
      let last = "";
      try {
        if ("fake" in cmd) {
          // The fake agent's own login (tests): clear its signed-out fail file.
          const file = opts.env.INSPA_FAKE_FAIL_FILE?.trim();
          if (file) rmSync(file, { force: true });
        } else {
          let waiting = false;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const stop = new AbortController();
          const outcome = await Promise.race([
            run(
              cmd,
              (raw) => {
                const line = scrub(raw, apiKey).trim();
                if (!line) return;
                last = line;
                const url = URL_RE.exec(line)?.[0];
                if (!waiting || url) {
                  waiting = true;
                  opts.publish({ type: "agent.signin", agent, state: "waiting", ...(url ? { url } : {}) });
                }
              },
              stop.signal,
            ),
            new Promise<{ code: null; timedOut: true }>((resolve) => {
              timer = setTimeout(() => resolve({ code: null, timedOut: true }), timeoutMs);
            }),
          ]);
          clearTimeout(timer);
          if ("timedOut" in outcome) {
            stop.abort();
            last = "The sign-in took too long. Try again.";
          } else if (outcome.code !== 0 && !last) last = `The sign-in ended with code ${String(outcome.code)}.`;
        }
        const after = result();
        opts.publish(
          after.signedIn
            ? { type: "agent.signin", agent, state: "signed-in", message: after.message }
            : { type: "agent.signin", agent, state: "failed", message: (last || after.message).slice(0, 2000) },
        );
        return after;
      } finally {
        busy = false;
      }
    },
  };
}
