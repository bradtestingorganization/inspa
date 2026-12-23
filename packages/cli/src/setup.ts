/**
 * First-run setup status (#184), served as `GET /api/setup`:
 *  - the agent the chat runs: is it here (`install`) and signed in (`signIn`)? ./agent-sign-in.ts asks the agent itself,
 *    on every request, so a sign-in made since shows without a restart. Nothing is printed about it at startup (#1453).
 *    `POST /api/setup/agent/get` and `/cancel` download Claude Code when it isn't here (#1390).
 *  - the screenshot browser. Nothing is launched or downloaded at startup (#1451): it is
 *    `unknown` until the first screenshot resolves it (found, or downloaded once), and this
 *    module only reports what happens then.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FindAgentDeps } from "@inspa/agents";
import { sharedScreenshotBrowser, type BrowserStatus, type DoctorDeps } from "@inspa/core";
import type { AgentInstall } from "@inspa/protocol";
import { agentAccounts, createAgentAccounts, type AgentAccounts } from "./agent-sign-in.js";
import { sendJson } from "./http.js";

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
  /** #1390: where the SDK's own executable is (tests pass a constant). */
  bundled?: (bin: "claude" | "codex") => string | undefined;
  /** #1390: the download's `fetch` (tests point `INSPA_CLAUDE_DIST_URL` at a local server instead). */
  fetch?: typeof fetch;
}

export interface Setup {
  info(): Promise<SetupInfo>;
  accounts: AgentAccounts;
  /** `POST /api/setup/agent/get` and `/cancel` (#1390); false for any other request. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  close(): void;
}

/** Say nothing about sign-in (it is read on each `info()`), and report on the screenshot browser once something uses it. */
export function startSetup(opts: SetupOptions): Setup {
  const { deps, findDeps, bundled, fetch } = opts;
  const accounts =
    deps || findDeps || bundled || fetch
      ? createAgentAccounts({ ...(deps ? { deps } : {}), ...(findDeps ? { findDeps } : {}), ...(bundled ? { bundled } : {}), ...(fetch ? { fetch } : {}) })
      : agentAccounts();
  const env = deps?.env ?? process.env;

  // INSPA_SKIP_BROWSER_CHECK=1 (the unit-test config sets it) keeps an edit's step shots from
  // resolving the browser; handoffs and exports still resolve it when they need it.
  const skip = opts.browser === false || (opts.browser === undefined && env.INSPA_SKIP_BROWSER_CHECK === "1");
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
    accounts,
    info: async () => ({ ...(await accounts.current()), browser: browser ? browser.getStatus() : { state: "unknown" } }),
    handle: async (req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path !== "/api/setup/agent/get" && path !== "/api/setup/agent/cancel") return false;
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "Use POST" });
        return true;
      }
      if (path.endsWith("/cancel")) accounts.cancel("claude");
      else if ((await accounts.current()).agent !== "claude") {
        sendJson(res, 409, { error: "Get Claude Code is only for the Claude agent." });
        return true;
      } else accounts.get("claude");
      sendJson(res, 200, { install: accounts.install("claude") });
      return true;
    },
    close: () => {
      off();
      accounts.close();
    },
  };
}
