/**
 * First-run setup status (#184), served as `GET /api/setup` and printed in the terminal:
 *  - is the designer's agent signed in (the one manual step)? Nothing is printed about it at
 *    startup (#1453): it is read from files and env on every `info()`, so the UI can ask at the
 *    first prompt and see a sign-in made since without a restart.
 *  - the screenshot browser. Nothing is launched or downloaded at startup (#1451): it is
 *    `unknown` until the first screenshot resolves it (found, or downloaded once), and this
 *    module only reports what happens then.
 *  - is the agent's program on this computer (#1390, ON-3)? The desktop build ships without Claude Code, so
 *    `install` says where it was found (agents find-agent.ts) or `not-installed` with the "Get Claude Code" action,
 *    which `POST /api/setup/agent/get` starts (download with progress, vendor checksum, agents agent-fetch.ts) and
 *    `POST /api/setup/agent/cancel` stops. Read on every `info()`, like sign-in.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  agentDataDir,
  bundledAgentPresent,
  CLAUDE_INSTALL_HINT,
  CODEX_INSTALL_HINT,
  fetchClaudeCode,
  findAgentExecutable,
  nodeFindAgentDeps,
  type AgentDownloadProgress,
  type FindAgentDeps,
} from "@inspa/agents";
import {
  claudeSignInStatus,
  nodeDoctorDeps,
  openaiSignInStatus,
  selectedAgent,
  sharedScreenshotBrowser,
  signedInMessage,
  signInHint,
  SIGN_IN_FIX,
  type BrowserStatus,
  type DoctorDeps,
  userConfigDir,
} from "@inspa/core";
import { sendJson } from "./http.js";

/** The one action setup offers for a missing agent (#1390). */
export const GET_CLAUDE_CODE = { id: "get-claude-code", label: "Get Claude Code" } as const;

/** Is the agent's program on this computer (#1390); null for agents inspa doesn't find (fake, cursor). */
export type AgentInstall =
  | { state: "installed"; source: "override" | "path" | "folder" | "fetched" | "bundled"; path?: string }
  | { state: "not-installed"; message: string; action?: typeof GET_CLAUDE_CODE }
  | { state: "downloading"; message: string; received: number; total?: number; version?: string }
  | { state: "failed"; message: string; action?: typeof GET_CLAUDE_CODE };

/** Wire format of `GET /api/setup`. */
export interface SetupInfo {
  agent: string;
  /** Null when the agent needs no sign-in (e.g. fake). */
  signIn: { signedIn: boolean; message: string; fix?: string } | null;
  browser: BrowserStatus;
  /** #1390: whether the agent's program is installed, and the action that gets it when not. */
  install: AgentInstall | null;
}

/** The part of {@link ScreenshotBrowser} the setup needs (tests pass a stub). */
export interface BrowserProbe {
  getStatus(): BrowserStatus;
  onStatus(listener: (s: BrowserStatus) => void): () => void;
  enableOnDemand(): void;
}

export interface SetupOptions {
  deps?: Pick<DoctorDeps, "env" | "readFile" | "platform" | "homeDir">;
  /** `false` leaves the screenshot browser alone: no status lines, no step shots (tests). */
  browser?: BrowserProbe | false;
  /** Terminal output. */
  out: (line: string) => void;
  /** #1390: how the agent's program is found (tests pass a fake file system). Default: this computer's. */
  findDeps?: FindAgentDeps;
  /** #1390: whether the SDK's own executable is installed (tests pass a constant). */
  bundled?: (bin: "claude" | "codex") => boolean;
  /** #1390: the download's `fetch` (tests point `INSPA_CLAUDE_DIST_URL` at a local server instead). */
  fetch?: typeof fetch;
}

export interface Setup {
  info(): SetupInfo;
  /** `POST /api/setup/agent/get` and `/cancel` (#1390); false for any other request. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  close(): void;
}

/** Where the selected agent's program is (#1390): the user's own, inspa's fetched copy, the SDK's own, or not-installed. */
export function agentInstallInfo(agent: string, find: FindAgentDeps, bundled: (bin: "claude" | "codex") => boolean): AgentInstall | null {
  const bin = agent === "claude" ? "claude" : agent === "openai" ? "codex" : undefined;
  if (!bin) return null;
  const found = findAgentExecutable(bin, find);
  if (found) return { state: "installed", source: found.source, path: found.path };
  if (bundled(bin)) return { state: "installed", source: "bundled" };
  return bin === "claude"
    ? { state: "not-installed", message: CLAUDE_INSTALL_HINT, action: GET_CLAUDE_CODE }
    : { state: "not-installed", message: CODEX_INSTALL_HINT };
}

function downloadingMessage(p: AgentDownloadProgress): string {
  const mb = (n: number) => `${(n / 1048576).toFixed(0)} MB`;
  return p.total ? `Getting Claude Code: ${mb(p.received)} of ${mb(p.total)}.` : `Getting Claude Code${p.received ? `: ${mb(p.received)}` : ""}.`;
}

export const SIGN_IN_LINE = `Claude Code isn't signed in yet, so prompts will fail. ${SIGN_IN_FIX}`;

/** The agent's sign-in status now (sync, files/env only): null when the agent needs none (e.g. fake). */
export function signInInfo(deps: Pick<DoctorDeps, "env" | "readFile" | "platform" | "homeDir">): SetupInfo["signIn"] {
  const agent = selectedAgent(deps.env);
  if (agent === "claude") {
    const s = claudeSignInStatus(deps as DoctorDeps);
    // #241: a provider that can't be used as saved says what to fix, not "sign in to Claude Code".
    return s.signedIn
      ? { signedIn: true, message: `${signedInMessage("Claude Code", s)}.` }
      : { signedIn: false, message: s.message ?? "Claude Code isn't signed in yet, so prompts will fail.", fix: s.fix ?? signInHint("claude") };
  }
  if (agent === "openai") {
    const s = openaiSignInStatus(deps as DoctorDeps);
    return s.signedIn
      ? { signedIn: true, message: `${signedInMessage("OpenAI Codex", s)}.` }
      : { signedIn: false, message: s.message ?? "OpenAI Codex isn't signed in yet, so prompts will fail.", fix: s.fix ?? signInHint("openai") };
  }
  if (agent === "fake") {
    // The fake agent told to fail as signed out (#1509's fail file) reports so here too, so tests can sign "in" by deleting it.
    const file = deps.env.INSPA_FAKE_FAIL_FILE?.trim();
    if (file && deps.readFile(file)?.trim() === "auth") {
      return { signedIn: false, message: "The fake agent isn't signed in.", fix: `Delete ${file} (INSPA_FAKE_FAIL_FILE), then check again.` };
    }
  }
  return null;
}

/** Say nothing about sign-in (it is read on each `info()`), and report on the screenshot browser once something uses it. */
export function startSetup(opts: SetupOptions): Setup {
  const deps = opts.deps ?? nodeDoctorDeps();
  const findDeps = opts.findDeps ?? nodeFindAgentDeps(agentDataDir(userConfigDir(deps.env, deps.platform, deps.homeDir)));
  // INSPA_NO_BUNDLED_AGENT=1 acts like the desktop build, which has no SDK-bundled executable (e2e).
  const bundled = opts.bundled ?? ((bin: "claude" | "codex") => deps.env.INSPA_NO_BUNDLED_AGENT !== "1" && bundledAgentPresent(bin));

  // #1390: one "Get Claude Code" download at a time; its state wins over what is on disk while it runs or failed.
  let download: { state: Extract<AgentInstall, { state: "downloading" | "failed" }>; abort?: AbortController } | undefined;
  const install = (): AgentInstall | null => {
    const agent = selectedAgent(deps.env);
    if (agent === "claude" && download) return download.state;
    return agentInstallInfo(agent, findDeps, bundled);
  };
  const get = (): void => {
    if (download?.state.state === "downloading") return;
    const abort = new AbortController();
    const current: NonNullable<typeof download> = { state: { state: "downloading", message: downloadingMessage({ received: 0 }), received: 0 }, abort };
    download = current;
    opts.out("Getting Claude Code…\n");
    fetchClaudeCode({
      dataDir: findDeps.dataDir ?? agentDataDir(userConfigDir(deps.env, deps.platform, deps.homeDir)),
      env: deps.env,
      signal: abort.signal,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      onProgress: (p) => {
        if (download === current)
          current.state = {
            state: "downloading",
            message: downloadingMessage(p),
            received: p.received,
            ...(p.total ? { total: p.total } : {}),
            ...(p.version ? { version: p.version } : {}),
          };
      },
    }).then(
      (r) => {
        if (download === current) download = undefined;
        opts.out(`✓ Claude Code ${r.version} is ready.\n`);
      },
      (err: Error) => {
        if (download !== current) return;
        if (err.name === "AbortError") download = undefined;
        else {
          download = { state: { state: "failed", message: err.message, action: GET_CLAUDE_CODE } };
          opts.out(`! ${err.message}\n`);
        }
      },
    );
  };
  const cancel = (): void => {
    if (download?.state.state === "downloading") download.abort?.abort();
    download = undefined;
  };

  // INSPA_SKIP_BROWSER_CHECK=1 (the unit-test config sets it) keeps an edit's step shots from
  // resolving the browser; handoffs and exports still resolve it when they need it.
  const skip = opts.browser === false || (opts.browser === undefined && deps.env.INSPA_SKIP_BROWSER_CHECK === "1");
  const browser = skip ? undefined : (opts.browser ?? sharedScreenshotBrowser());
  let off = () => {};
  if (browser) {
    browser.enableOnDemand();
    off = browser.onStatus((s) => {
      if (s.state === "downloading") opts.out(`${s.message}\n`);
      if (s.state === "unavailable") {
        opts.out(`! Handoffs will skip screenshots: ${s.reason}.\n`);
      }
    });
  }
  return {
    info: () => ({
      agent: selectedAgent(deps.env),
      signIn: signInInfo(deps),
      browser: browser ? browser.getStatus() : { state: "unknown" },
      install: install(),
    }),
    handle: async (req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path !== "/api/setup/agent/get" && path !== "/api/setup/agent/cancel") return false;
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "Use POST" });
        return true;
      }
      if (path.endsWith("/cancel")) cancel();
      else if (selectedAgent(deps.env) !== "claude") {
        sendJson(res, 409, { error: "Get Claude Code is only for the Claude agent." });
        return true;
      } else if (install()?.state !== "installed") get();
      sendJson(res, 200, { install: install() });
      return true;
    },
    close: () => {
      off();
      cancel();
    },
  };
}
