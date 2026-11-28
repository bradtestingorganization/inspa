/**
 * First-run setup status (#184), served as `GET /api/setup` and printed in the terminal:
 *  - is the designer's agent signed in (the one manual step)? Nothing is printed about it at
 *    startup (#1453): it is read from files and env on every `info()`, so the UI can ask at the
 *    first prompt and see a sign-in made since without a restart.
 *  - the screenshot browser. Nothing is launched or downloaded at startup (#1451): it is
 *    `unknown` until the first screenshot resolves it (found, or downloaded once), and this
 *    module only reports what happens then.
 */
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
} from "@inspa/core";

/** Wire format of `GET /api/setup`. */
export interface SetupInfo {
  agent: string;
  /** Null when the agent needs no sign-in (e.g. fake). */
  signIn: { signedIn: boolean; message: string; fix?: string } | null;
  browser: BrowserStatus;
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
}

export interface Setup {
  info(): SetupInfo;
  close(): void;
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
    info: () => ({ agent: selectedAgent(deps.env), signIn: signInInfo(deps), browser: browser ? browser.getStatus() : { state: "unknown" } }),
    close: () => off(),
  };
}
