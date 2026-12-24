/**
 * `inspa doctor`: preflight checks that tell a designer, up front and in
 * plain words, what is missing for the Inspa loop and how to fix it.
 *
 * Every shell / filesystem access goes through injected `DoctorDeps`, so the
 * checks are unit-tested without a real git, `gh`, network or SDK.
 */
import { posix, win32 } from "node:path";
import { AGENT_NAMES } from "../agent/index.js";
import { CURSOR_BINS } from "@inspa/agents";
import { CURSOR_INSTALL_HINT, signInHint } from "@inspa/agents";
import { providerEnv, providerFor, providerLabel, ProviderConfigError } from "@inspa/agents";
import { isModelService, MODEL_SERVICE_NAMES } from "@inspa/protocol";
import { readModelService } from "../model-keys.js";
import { readAgentChoice, readAgentProvider, type ProviderSetting } from "../user-settings.js";
import { SCREENSHOT_BROWSER_FIX, type BrowserStatus } from "../screenshot-browser.js";

/** Result of one check. `ok: false` with `severity: "warning"` never fails the run. */
export interface CheckResult {
  id: "node" | "git" | "vite-plugin" | "gh" | "agent" | "signin" | "agents" | "browser";
  ok: boolean;
  /** `error` = hard failure (non-zero exit), `warning` = degraded but usable. Only set when `ok` is false. */
  severity?: "error" | "warning";
  message: string;
  /** Exact thing to do to fix it. */
  fix?: string;
}

/** Outcome of running a command. `null` from `exec` means the command was not found. */
export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface DoctorDeps {
  /** e.g. `process.versions.node` → "22.12.0" */
  nodeVersion: string;
  /** Selects path semantics (`win32` vs posix). Defaults to posix. */
  platform?: string;
  env: Record<string, string | undefined>;
  /** Run a command without a shell. Returns null when the executable is not found. */
  exec(cmd: string, args: string[], cwd: string): ExecResult | null;
  /** Read a text file, or undefined if it does not exist. */
  readFile(path: string): string | undefined;
  /** True if the npm package `name` can be found from directory `fromDir`. */
  resolvePackage(name: string, fromDir: string): boolean;
  /** The user's home directory (for Claude Code's login files). Default: HOME / USERPROFILE. */
  homeDir?: string;
  /**
   * The command that installs the Vite plugin, shown in the vite-plugin fix. The CLI passes its
   * `installCommand()` (a local checkout path until the package is on npm, #34). Default:
   * `npm install -D @inspa/vite-plugin`.
   */
  pluginInstallCommand?: string;
}

export const VITE_CONFIG_NAMES = ["vite.config.ts", "vite.config.mts", "vite.config.js", "vite.config.mjs", "vite.config.cts", "vite.config.cjs"] as const;

export const CLAUDE_SDK = "@anthropic-ai/claude-agent-sdk";
/** The OpenAI Codex SDK (#530); same value as `OPENAI_SDK` in agent/openai.ts. */
export const CODEX_SDK = "@openai/codex-sdk";
const PLUGIN_PKG = "@inspa/vite-plugin";
const NEXT_PKG = "@inspa/next";
/** Next.js config names, in the order `detectFramework` (packages/cli/src/devserver.ts) tries them. */
export const NEXT_CONFIG_NAMES = ["next.config.js", "next.config.mjs", "next.config.ts", "next.config.cjs"] as const;
const KNOWN_AGENTS: readonly string[] = AGENT_NAMES;

/** Cursor CLI binaries the doctor looks for: `INSPA_CURSOR_BIN`, else `cursor-agent`, then `agent` (same as CursorAgent). */
export function cursorBins(env: Record<string, string | undefined>): string[] {
  const bin = env.INSPA_CURSOR_BIN?.trim();
  return bin ? [bin] : [...CURSOR_BINS];
}

/** The first Cursor CLI binary that runs (`<bin> --version`), or undefined when none is on PATH. */
export function findCursorBin(cwd: string, deps: DoctorDeps): string | undefined {
  return cursorBins(deps.env).find((bin) => deps.exec(bin, ["--version"], cwd) !== null);
}

/** True if `version` (e.g. "v20.19.1" or "22.12.0") satisfies `^20.19.0 || >=22.12.0` (Vite's requirement). */
export function nodeVersionOk(version: string): boolean {
  const m = /^v?(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major === 20) return minor >= 19;
  if (major === 22) return minor >= 12;
  return major > 22;
}

export function checkNode(deps: DoctorDeps): CheckResult {
  const v = deps.nodeVersion.replace(/^v/, "");
  if (nodeVersionOk(v)) return { id: "node", ok: true, message: `Node ${v}` };
  return {
    id: "node",
    ok: false,
    severity: "error",
    message: `Node ${v} is too old for Inspa and Vite (needs 20.19+ or 22.12+).`,
    fix: "Install Node 22 LTS from https://nodejs.org (or `nvm install 22`).",
  };
}

export function checkGit(cwd: string, deps: DoctorDeps): CheckResult {
  const r = deps.exec("git", ["rev-parse", "--show-toplevel"], cwd);
  if (r === null) {
    return {
      id: "git",
      ok: false,
      severity: "error",
      message: "git is not installed. Inspa needs it for variants and handoff branches.",
      fix: "Install git from https://git-scm.com/downloads",
    };
  }
  if (r.code !== 0) {
    return {
      id: "git",
      ok: false,
      severity: "error",
      message: `${cwd} is not inside a git repository.`,
      fix: "Run Inspa from your app's repo folder (or run `git init` there).",
    };
  }
  return { id: "git", ok: true, message: `git repository at ${r.stdout.trim()}` };
}

/**
 * Very small heuristic: the config binds `pkg` (default import or `const x = require(pkg)`) and
 * calls that binding later on. A named/namespace import or an inline `require(pkg)(...)` is
 * accepted on any mention of the package.
 */
function configUsesPlugin(source: string, pkg: string = PLUGIN_PKG): boolean {
  const q = pkg.replace(/[/@]/g, "\\$&");
  const bound =
    new RegExp(`import\\s+(\\w+)[^;]*?from\\s*["']${q}["']`).exec(source) ??
    new RegExp(`(?:const|let|var)\\s+(\\w+)\\s*=\\s*require\\(\\s*["']${q}["']\\s*\\)`).exec(source);
  if (bound && bound[1]) return new RegExp(`\\b${bound[1]}\\s*\\(`).test(source.slice(bound.index + bound[0].length));
  return source.includes(pkg);
}

/**
 * The `vite-plugin` check: the app's bundler config stamps elements with their source. A
 * vite.config wins; with none, a next.config must wrap its export in `withInspa` (#1172).
 * The id stays `vite-plugin` for the JSON output and UI.
 */
export function checkVitePlugin(cwd: string, deps: DoctorDeps): CheckResult {
  const path = deps.platform === "win32" ? win32 : posix;
  for (const name of VITE_CONFIG_NAMES) {
    const source = deps.readFile(path.join(cwd, name));
    if (source === undefined) continue;
    if (configUsesPlugin(source)) {
      return { id: "vite-plugin", ok: true, message: `${name} uses the Inspa plugin` };
    }
    return {
      id: "vite-plugin",
      ok: false,
      severity: "error",
      message: `${name} does not use the Inspa Vite plugin, so elements can't be clicked to source.`,
      fix: `${deps.pluginInstallCommand ?? `npm install -D ${PLUGIN_PKG}`}, then in ${name}: import inspa from "${PLUGIN_PKG}" and add inspa() to plugins.`,
    };
  }
  for (const name of NEXT_CONFIG_NAMES) {
    const source = deps.readFile(path.join(cwd, name));
    if (source === undefined) continue;
    if (configUsesPlugin(source, NEXT_PKG)) {
      return { id: "vite-plugin", ok: true, message: `${name} uses withInspa` };
    }
    return {
      id: "vite-plugin",
      ok: false,
      severity: "error",
      message: `${name} does not use withInspa from ${NEXT_PKG}, so elements can't be clicked to source.`,
      fix:
        `Run \`inspa init\` if your version sets this up, or by hand: npm install -D ${NEXT_PKG}, then in ${name}: ` +
        `import withInspa from "${NEXT_PKG}" and wrap your config: export default withInspa({ /* your config */ }).`,
    };
  }
  return {
    id: "vite-plugin",
    ok: false,
    severity: "error",
    message: `No vite.config or next.config file in ${cwd}. Inspa works with React apps built with Vite or Next.js.`,
    fix: "Run `inspa` from the folder that has your vite.config.ts or next.config.mjs.",
  };
}

export function checkGh(cwd: string, deps: DoctorDeps): CheckResult {
  // What hand-off does without gh (#1454): push with git, then open the host's new-pull-request page.
  const degraded = "Hand-off still pushes the branch with git and opens GitHub's page for a new pull request, where you press Create.";
  const version = deps.exec("gh", ["--version"], cwd);
  if (version === null || version.code !== 0) {
    return {
      id: "gh",
      ok: false,
      severity: "warning",
      message: `GitHub CLI (gh) is not installed. ${degraded}`,
      fix: "Install it from https://cli.github.com, then run `gh auth login`.",
    };
  }
  // `gh auth token` reads gh's saved login without the network (`gh auth status` calls GitHub, and
  // offline it says "not logged in"). Its output is the token: callers must not keep or print stdout.
  const auth = deps.exec("gh", ["auth", "token"], cwd);
  if (auth === null || auth.code !== 0) {
    return {
      id: "gh",
      ok: false,
      severity: "warning",
      message: `GitHub CLI (gh) has no saved login. ${degraded}`,
      fix: "Run `gh auth login`.",
    };
  }
  return { id: "gh", ok: true, message: "GitHub CLI (gh) is logged in" };
}

/**
 * `moduleDirs` are extra directories to resolve the SDK from (e.g. where
 * @inspa/core itself is installed), besides `cwd`.
 */
export function checkAgent(cwd: string, deps: DoctorDeps, moduleDirs: readonly string[] = []): CheckResult {
  const raw = deps.env.INSPA_AGENT;
  const name = agentInUse(deps);
  if (!KNOWN_AGENTS.includes(name)) {
    return {
      id: "agent",
      ok: false,
      severity: "error",
      message: `INSPA_AGENT=${JSON.stringify(raw)} is not a known agent.`,
      fix: `Set INSPA_AGENT to one of: ${KNOWN_AGENTS.join(", ")} (or unset it to use claude).`,
    };
  }
  if (name === "fake") {
    return { id: "agent", ok: true, message: "Agent: fake (deterministic test edits, no AI)" };
  }
  if (name === "cursor") {
    const bin = findCursorBin(cwd, deps);
    if (bin) return { id: "agent", ok: true, message: `Agent: cursor (Cursor CLI \`${bin}\` found)` };
    return {
      id: "agent",
      ok: false,
      severity: "error",
      message: `Agent: cursor, but the Cursor CLI (${cursorBins(deps.env).join(" or ")}) is not installed or not on PATH.`,
      fix: CURSOR_INSTALL_HINT,
    };
  }
  const sdk = name === "openai" ? CODEX_SDK : CLAUDE_SDK;
  const found = [cwd, ...moduleDirs].some((dir) => deps.resolvePackage(sdk, dir));
  if (!found) {
    return {
      id: "agent",
      ok: false,
      severity: "error",
      message: `Agent: ${name}, but ${sdk} (which ships with Inspa) is missing, so the install is incomplete.`,
      fix: "Reinstall Inspa, then check again.",
    };
  }
  return {
    id: "agent",
    ok: true,
    message: `Agent: ${name === "openai" ? "openai (OpenAI Codex)" : isModelService(name) ? `${name} (${MODEL_SERVICE_NAMES[name]})` : name} (${sdk} found)`,
  };
}

/** The one thing a designer must do by hand: sign in to their own Claude Code (#1390: one wording, agents `signInHint`). */
export const SIGN_IN_FIX = signInHint("claude");

/**
 * `provider`: the cloud provider the agent runs through (#241), when one is picked: "Amazon Bedrock (eu-west-1)".
 * Signed out with `message` and `fix`: the picked provider can't be used as saved, and that is the fix (not "run `claude`").
 */
export type SignInStatus = { signedIn: true; via: string; provider?: string } | { signedIn: false; message?: string; fix?: string };

/** The user's saved agent provider (#241), read through the doctor's own file access. */
export function providerSetting(deps: Pick<DoctorDeps, "env" | "readFile" | "platform" | "homeDir">): ProviderSetting {
  const home = deps.homeDir ?? deps.env.HOME ?? deps.env.USERPROFILE;
  // Posix paths unless the deps say win32, like every other doctor check.
  return readAgentProvider({ env: deps.env, readFile: deps.readFile, platform: deps.platform ?? "linux", ...(home ? { home } : {}) });
}

/**
 * Is Claude Code signed in? Checked from files and env only, never by calling the agent:
 * the picked provider (#241: Amazon Bedrock or Google Vertex AI in the user settings file),
 * an API key / OAuth token / Bedrock / Vertex env var, Claude Code's credentials file
 * (`~/.claude/.credentials.json`, Linux and Windows), or the account recorded in
 * `~/.claude.json` after `claude` sign-in (macOS keeps the token in the Keychain).
 * `CLAUDE_CONFIG_DIR` moves both files.
 */
export function claudeSignInStatus(deps: DoctorDeps): SignInStatus {
  const env = deps.env;
  const setting = providerSetting(deps);
  if (!setting.ok) return { signedIn: false, message: setting.error.message, fix: setting.error.fix };
  const provider = providerFor("claude", setting.provider);
  if (provider.kind !== "anthropic") {
    const label = providerLabel(provider);
    return { signedIn: true, via: label, provider: label };
  }
  if (env.ANTHROPIC_API_KEY?.trim()) return { signedIn: true, via: "ANTHROPIC_API_KEY" };
  if (env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return { signedIn: true, via: "CLAUDE_CODE_OAUTH_TOKEN" };
  if (env.CLAUDE_CODE_USE_BEDROCK === "1") return { signedIn: true, via: "Amazon Bedrock" };
  if (env.CLAUDE_CODE_USE_VERTEX === "1") return { signedIn: true, via: "Google Vertex AI" };
  const path = deps.platform === "win32" ? win32 : posix;
  const home = deps.homeDir ?? env.HOME ?? env.USERPROFILE;
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() || (home ? path.join(home, ".claude") : undefined);
  if (configDir && deps.readFile(path.join(configDir, ".credentials.json"))?.includes("accessToken")) {
    return { signedIn: true, via: "Claude Code login" };
  }
  const globalConfig = env.CLAUDE_CONFIG_DIR?.trim()
    ? path.join(env.CLAUDE_CONFIG_DIR.trim(), ".claude.json")
    : home
      ? path.join(home, ".claude.json")
      : undefined;
  const raw = globalConfig ? deps.readFile(globalConfig) : undefined;
  if (raw) {
    try {
      const cfg = JSON.parse(raw) as { oauthAccount?: unknown; primaryApiKey?: unknown };
      if (cfg.oauthAccount && typeof cfg.oauthAccount === "object") return { signedIn: true, via: "Claude Code login" };
      if (typeof cfg.primaryApiKey === "string" && cfg.primaryApiKey) return { signedIn: true, via: "Claude Code API key" };
    } catch {
      /* unreadable config: treat as not signed in */
    }
  }
  return { signedIn: false };
}

/** The one thing a designer must do by hand for the OpenAI provider (#530). */
export const OPENAI_SIGN_IN_FIX = signInHint("openai");

/**
 * Is OpenAI Codex usable? Checked from files and env only, never by calling the agent:
 * the picked provider (#241: Azure OpenAI, whose key must be in its environment variable),
 * `OPENAI_API_KEY` / `CODEX_API_KEY`, or Codex's login file `auth.json` in `CODEX_HOME`
 * (default `~/.codex`), written by `codex login`.
 */
export function openaiSignInStatus(deps: DoctorDeps): SignInStatus {
  const env = deps.env;
  const setting = providerSetting(deps);
  if (!setting.ok) return { signedIn: false, message: setting.error.message, fix: setting.error.fix };
  const provider = providerFor("openai", setting.provider);
  if (provider.kind !== "anthropic") {
    try {
      const { label } = providerEnv(provider, env);
      return { signedIn: true, via: label, provider: label };
    } catch (err) {
      if (err instanceof ProviderConfigError) return { signedIn: false, message: err.message, fix: err.fix };
      throw err;
    }
  }
  if (env.OPENAI_API_KEY?.trim()) return { signedIn: true, via: "OPENAI_API_KEY" };
  if (env.CODEX_API_KEY?.trim()) return { signedIn: true, via: "CODEX_API_KEY" };
  const path = deps.platform === "win32" ? win32 : posix;
  const home = deps.homeDir ?? env.HOME ?? env.USERPROFILE;
  const codexHome = env.CODEX_HOME?.trim() || (home ? path.join(home, ".codex") : undefined);
  const raw = codexHome ? deps.readFile(path.join(codexHome, "auth.json")) : undefined;
  if (raw) {
    try {
      const auth = JSON.parse(raw) as { OPENAI_API_KEY?: unknown; tokens?: unknown };
      if (auth.tokens && typeof auth.tokens === "object") return { signedIn: true, via: "Codex ChatGPT login" };
      if (typeof auth.OPENAI_API_KEY === "string" && auth.OPENAI_API_KEY) return { signedIn: true, via: "Codex API key login" };
    } catch {
      /* unreadable auth file: treat as not signed in */
    }
  }
  return { signedIn: false };
}

/** The one thing a designer must do by hand for the cursor agent (#884). */
export const CURSOR_SIGN_IN_FIX = signInHint("cursor");

/**
 * Is the Cursor CLI signed in? `CURSOR_API_KEY`, else `<bin> status` reports a login
 * ("Logged in as ..."). Unlike claude/openai this runs the CLI (it keeps its token in
 * the OS keychain), but `status` is a local, read-only command.
 */
export function cursorSignInStatus(deps: DoctorDeps, cwd: string): SignInStatus {
  if (deps.env.CURSOR_API_KEY?.trim()) return { signedIn: true, via: "CURSOR_API_KEY" };
  for (const bin of cursorBins(deps.env)) {
    const r = deps.exec(bin, ["status"], cwd);
    if (r === null) continue;
    // eslint-disable-next-line no-control-regex
    const out = `${r.stdout}\n${r.stderr}`.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    if (r.code === 0 && /logged in/i.test(out) && !/not logged in/i.test(out)) {
      return { signedIn: true, via: "Cursor CLI login" };
    }
    return { signedIn: false };
  }
  return { signedIn: false };
}

/** The selected agent name (`claude` when INSPA_AGENT is unset), lowercased. */
export function selectedAgent(env: Record<string, string | undefined>): string {
  return (env.INSPA_AGENT ?? "").trim().toLowerCase() || "claude";
}

/** The agent Inspa runs: `INSPA_AGENT`, else the one the person chose (user-settings.ts), else `claude`. */
export function agentInUse(deps: Pick<DoctorDeps, "env" | "readFile" | "platform" | "homeDir">): string {
  if (deps.env.INSPA_AGENT?.trim()) return selectedAgent(deps.env);
  const home = deps.homeDir ?? deps.env.HOME ?? deps.env.USERPROFILE;
  return readAgentChoice({ env: deps.env, readFile: deps.readFile, platform: deps.platform ?? "linux", ...(home ? { home } : {}) }) ?? "claude";
}

/**
 * Sign-in check: for the claude, openai and cursor agents; a warning (never blocks), with the exact fix.
 * `cwd` is where the cursor agent's `status` command runs (default: the home directory).
 */
export function checkSignIn(deps: DoctorDeps, cwd?: string): CheckResult {
  const agent = agentInUse(deps);
  if (agent === "cursor") {
    const dir = cwd ?? deps.homeDir ?? deps.env.HOME ?? deps.env.USERPROFILE ?? ".";
    const c = cursorSignInStatus(deps, dir);
    if (c.signedIn) return { id: "signin", ok: true, message: `Cursor CLI is signed in (${c.via})` };
    return {
      id: "signin",
      ok: false,
      severity: "warning",
      message: "Cursor CLI is not signed in, so prompts will fail until you sign in.",
      fix: CURSOR_SIGN_IN_FIX,
    };
  }
  if (agent === "openai") {
    const o = openaiSignInStatus(deps);
    if (o.signedIn) return { id: "signin", ok: true, message: signedInMessage("OpenAI Codex", o) };
    return {
      id: "signin",
      ok: false,
      severity: "warning",
      message: o.message ? `OpenAI Codex can't run: ${o.message}` : "OpenAI Codex is not signed in, so prompts will fail until you sign in.",
      fix: o.fix ?? OPENAI_SIGN_IN_FIX,
    };
  }
  if (isModelService(agent)) {
    const name = MODEL_SERVICE_NAMES[agent];
    const home = deps.homeDir ?? deps.env.HOME ?? deps.env.USERPROFILE;
    if (readModelService(agent, { env: deps.env, readFile: deps.readFile, platform: deps.platform ?? "linux", ...(home ? { home } : {}) }))
      return { id: "signin", ok: true, message: `${name} has your key` };
    return {
      id: "signin",
      ok: false,
      severity: "warning",
      message: `No key is saved for ${name}, so prompts will fail until you add one.`,
      fix: "Add your key in Inspa, in Settings › Agents.",
    };
  }
  if (agent !== "claude") return { id: "signin", ok: true, message: `Sign-in: not needed for the ${agent} agent` };
  const s = claudeSignInStatus(deps);
  if (s.signedIn) return { id: "signin", ok: true, message: signedInMessage("Claude Code", s) };
  return {
    id: "signin",
    ok: false,
    severity: "warning",
    message: s.message ? `Claude Code can't run: ${s.message}` : "Claude Code is not signed in, so prompts will fail until you sign in.",
    fix: s.fix ?? SIGN_IN_FIX,
  };
}

/** "Claude Code is signed in through Amazon Bedrock (eu-west-1)" with a provider (#241), else "… is signed in (how)". */
export function signedInMessage(agent: string, s: Extract<SignInStatus, { signedIn: true }>): string {
  return s.provider ? `${agent} is signed in through ${s.provider}` : `${agent} is signed in (${s.via})`;
}

/**
 * Every agent Inspa can drive, found or not and signed in or not (#1444), from the same files, env and
 * `cursor-agent status` the sign-in check reads. Only labels are printed, never a key or a token. Always ok:
 * it informs, and the `signin` check warns about the agent Inspa uses.
 */
export function checkAgents(cwd: string, deps: DoctorDeps, moduleDirs: readonly string[] = []): CheckResult {
  const has = (sdk: string) => [cwd, ...moduleDirs].some((dir) => deps.resolvePackage(sdk, dir));
  const describe = (label: string, found: boolean, status: () => SignInStatus) => {
    if (!found) return `${label} not found`;
    const s = status();
    if (s.signedIn) return s.provider ? `${label} signed in through ${s.provider}` : `${label} signed in (${s.via})`;
    return s.message ? `${label} can't run (${s.message})` : `${label} not signed in`;
  };
  const cursorBin = findCursorBin(cwd, deps);
  const agents = [
    describe("Claude Code", has(CLAUDE_SDK), () => claudeSignInStatus(deps)),
    describe("OpenAI Codex", has(CODEX_SDK), () => openaiSignInStatus(deps)),
    describe("Cursor CLI", cursorBin !== undefined, () => cursorSignInStatus(deps, cwd)),
  ];
  // Informational: the selected agent's own sign-in is the `signin` line, so this never warns twice.
  const message = `Agents: ${agents.join("; ")}.`;
  return { id: "agents", ok: true, message: `${message} INSPA_AGENT=claude|openai|cursor picks the one Inspa uses.` };
}

/** Screenshot-browser check, from a resolved {@link BrowserStatus}. A warning: handoff works without screenshots. */
export function checkScreenshotBrowser(status: BrowserStatus): CheckResult {
  if (status.state === "ready") return { id: "browser", ok: true, message: `Screenshot browser: ${status.browser}` };
  const reason = status.state === "unavailable" ? status.reason : "it could not be checked";
  return {
    id: "browser",
    ok: false,
    severity: "warning",
    message: `No screenshot browser: ${reason}. Handoffs will open PRs without before/after screenshots.`,
    fix: SCREENSHOT_BROWSER_FIX,
  };
}

export interface RunChecksOptions {
  /** Extra directories to look for the Claude Agent SDK in. */
  moduleDirs?: readonly string[];
}

/** Run every preflight check, in display order. */
export function runChecks(cwd: string, deps: DoctorDeps, options: RunChecksOptions = {}): CheckResult[] {
  return [
    checkNode(deps),
    checkGit(cwd, deps),
    checkVitePlugin(cwd, deps),
    checkGh(cwd, deps),
    checkAgent(cwd, deps, options.moduleDirs),
    checkSignIn(deps, cwd),
  ];
}

/** True if any check is a hard failure. */
export function hasHardFailure(results: readonly CheckResult[]): boolean {
  return results.some((r) => !r.ok && r.severity !== "warning");
}
