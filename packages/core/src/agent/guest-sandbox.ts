/**
 * Guest runs (#240, master doc › PANEL-Actions › P0-4 "Safe guest runs", Decisions › Guest agents): a guest's run
 * happens on the host's machine in a sandbox with edit tools only: no shell, no network, no env. This file is the
 * profile every adapter honours when a task says `sandbox: "guest"`:
 *
 *  - `guestToolScope()`: the only tools a guest run may use (Read, Edit, MultiEdit, Write; no search, no shell, no
 *    web, no sub-agents) and the only MCP tools (inspa's own read tools).
 *  - `isSecretPath(path, cwd)`: files a guest run may never read or write: env files, keys, package-manager auth,
 *    git internals, ssh, and anything outside the project.
 *  - `guestWriteRefusal(path, cwd)`: files a guest run may read but never write: the agents' own config (a written
 *    hook or MCP server would give the next run a shell) and inspa's settings.
 *  - `guestEnv(env, provider)`: the agent process's environment reduced to an allowlist.
 *  - `guestToolRefusal(tool, input, cwd)`: the check `checkToolUse` (Claude) and the fake agent run per tool call.
 *
 * Pure apart from `guestToolRefusal`, which also resolves symlinks so a link inside the project can't point out of it.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { isInside } from "./paths.js";

/** The sandboxes a run can ask for. Only guest runs today. */
export type RunSandbox = "guest";
export const RUN_SANDBOXES = ["guest"] as const satisfies readonly RunSandbox[];

/** File tools a guest run may use: read and edit, nothing that searches, runs or fetches. */
export const GUEST_TOOLS = ["Read", "Edit", "MultiEdit", "Write"] as const;

/** Tools taken out of a guest run's context outright (shell, network, sub-agents, search). */
export const GUEST_DISALLOWED_TOOLS = [
  "Bash",
  "BashOutput",
  "KillShell",
  "WebFetch",
  "WebSearch",
  "Task",
  "NotebookEdit",
  "Glob",
  "Grep",
  "LS",
] as const;

/**
 * inspa's MCP read tools (packages/cli/src/mcp/tools), the only MCP tools a guest run may call. Kept here by name
 * because core does not depend on the cli; the tools that change anything (handoff, record_step, pick_variant,
 * variants, check) are not in it.
 */
export const INSPA_MCP_READ_TOOLS = [
  "list_tokens",
  "list_components",
  "get_component",
  "resolve_element",
  "get_selection",
  "get_styles",
  "get_notes",
  "get_session",
  "list_routes",
  "find_usages",
  "get_page_errors",
] as const;

/** The MCP server name inspa registers as. */
export const INSPA_MCP_SERVER = "inspa";

export interface GuestToolScope {
  /** Built-in tools the run may use. */
  tools: readonly string[];
  /** Built-in tools removed from the run. */
  disallowedTools: readonly string[];
  /** MCP tools the run may call, full names (`mcp__inspa__list_tokens`). */
  mcpTools: readonly string[];
}

/** What a guest run may use. */
export function guestToolScope(): GuestToolScope {
  return {
    tools: GUEST_TOOLS,
    disallowedTools: GUEST_DISALLOWED_TOOLS,
    mcpTools: INSPA_MCP_READ_TOOLS.map((t) => `mcp__${INSPA_MCP_SERVER}__${t}`),
  };
}

/** File names (lower case) a guest run never reads or writes. */
const SECRET_NAMES = new Set([
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".pnpmrc",
  ".netrc",
  ".pgpass",
  ".pypirc",
  ".git-credentials",
  ".htpasswd",
  ".dockercfg",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
]);
/** Extensions (lower case) of key and certificate files. */
const SECRET_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".gpg", ".asc"];
/** Folders (lower case) whose whole contents are off limits. */
const SECRET_DIRS = new Set([".git", ".ssh", ".gnupg", ".aws", ".azure", ".docker", ".kube", ".claude", ".cursor", ".codex", ".config"]);
/** Files (lower case) in the project root that hold MCP servers or agent config, with their own env and keys. */
const SECRET_ROOT_FILES = new Set([".mcp.json"]);

/** Root-relative path segments of `abs` (lower case), or undefined when it is outside `cwd`. */
function segmentsOf(cwd: string, abs: string): string[] | undefined {
  if (!isInside(cwd, abs)) return undefined;
  const rel = relative(resolve(cwd), abs);
  return rel ? rel.split(sep).map((s) => s.toLowerCase()) : [];
}

/**
 * True when a guest run may not read or write `path` (relative to `cwd`, or absolute): anything outside the
 * project; `.env`, `.env.*`, `*.env` and `.envrc`; keys and certificates (`*.pem`, `*.key`, ...); package-manager and other auth
 * files (`.npmrc`, `.netrc`, ...); `.git/` and other credential folders (`.ssh`, `.aws`, ...); `~/.ssh`; the
 * agents' own config (`.claude/`, `.cursor/`, `.codex/`, `.mcp.json`), which can carry keys in an `env` block.
 * Names are compared case-insensitively (macOS and Windows file systems are). Pure: symlinks are not followed.
 */
export function isSecretPath(path: string, cwd: string): boolean {
  if (typeof path !== "string" || !path || path.includes("\0")) return true;
  const abs = resolve(cwd, expandHome(path));
  const ssh = resolve(homedir(), ".ssh");
  if (isInside(ssh, abs)) return true;
  const segs = segmentsOf(cwd, abs);
  if (!segs) return true;
  if (segs.length === 1 && SECRET_ROOT_FILES.has(segs[0]!)) return true;
  for (const seg of segs.slice(0, -1)) if (SECRET_DIRS.has(seg)) return true;
  const name = segs.at(-1) ?? "";
  if (SECRET_DIRS.has(name)) return true;
  if (name === ".env" || name.startsWith(".env.") || name.endsWith(".env") || name === ".envrc") return true;
  if (SECRET_NAMES.has(name) || /^id_[a-z0-9]+(\.pub)?$/.test(name)) return true;
  return SECRET_EXTENSIONS.some((ext) => name.endsWith(ext));
}

/** Files (lower case, root-relative) a guest run may read but not write: inspa's settings and house rules. */
const READ_ONLY_DIRS = new Set([".inspa", ".github", ".husky", ".vscode", ".idea"]);

/**
 * Why a guest run may not write `path`, beyond `isSecretPath`: inspa's own settings and house rules (`.inspa/`),
 * CI and git hooks (`.github/`, `.husky/`) and editor tasks (`.vscode/`), which the host's machine runs. Undefined
 * when the write is allowed.
 */
export function guestWriteRefusal(path: string, cwd: string): string | undefined {
  const segs = segmentsOf(cwd, resolve(cwd, path));
  if (!segs) return undefined; // isSecretPath refuses it
  const dir = segs.find((s, i) => i < segs.length - 1 && READ_ONLY_DIRS.has(s));
  if (dir) return `A guest's run can't change ${path}: ${dir}/ is the host's own settings and automation.`;
  return undefined;
}

/** `~/x` → `<home>/x`, so `~/.ssh/id_rsa` is seen for what it is. */
function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return resolve(homedir(), path.slice(2));
  return path;
}

/** Variables every agent process may keep: where programs are, where home is, language, time zone, temp. */
const BASE_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LANGUAGE",
  "TZ",
  "TMPDIR",
  "TERM",
  // Windows: the process can't start without these, and `Path` is spelled so there.
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  // Reaching the provider through a company proxy, with its certificate.
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
];

/**
 * Each provider's own sign-in and endpoint variables: what its CLI needs to reach the model as the host.
 * Cloud provider keys (AWS, Google, Azure) are not here: they open far more than the model.
 */
export const PROVIDER_AUTH_ENV: Readonly<Record<string, readonly string[]>> = {
  claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "CLAUDE_AGENT_SDK_CLIENT_APP"],
  openai: ["CODEX_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_HOME"],
  cursor: ["CURSOR_API_KEY", "CURSOR_CONFIG_DIR"],
  fake: [],
};

/**
 * The environment a guest run's agent process gets: `env` reduced to `BASE_ENV` (plus `LC_*`) and the provider's
 * own auth variables (`PROVIDER_AUTH_ENV`). Everything else is dropped: app secrets, `GITHUB_TOKEN`, cloud keys,
 * inspa's own variables. Keys are matched case-insensitively (Windows spells `Path`), kept as spelled.
 */
export function guestEnv(env: NodeJS.ProcessEnv | Record<string, string | undefined>, provider?: string): Record<string, string> {
  const allowed = new Set([...BASE_ENV, ...(provider ? (PROVIDER_AUTH_ENV[provider] ?? []) : [])]);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    const upper = key.toUpperCase();
    if (allowed.has(upper) || upper.startsWith("LC_")) out[key] = value;
  }
  return out;
}

/** Tool input keys that carry a filesystem path. */
const PATH_KEYS = ["file_path", "path", "notebook_path"] as const;
const WRITE_TOOLS = new Set(["Edit", "MultiEdit", "Write"]);

/** The plain refusal for a secret path. */
export function secretPathRefusal(path: string): string {
  return `A guest's run can't read or change ${path}: env files, keys, git internals and anything outside the project are off limits.`;
}

/** True when `abs` exists and its real path (symlinks followed) is outside the real `cwd`. */
function linksOut(cwd: string, abs: string): boolean {
  let real: string;
  try {
    real = realpathSync(abs);
  } catch {
    // A new file: its folder decides.
    try {
      real = resolve(realpathSync(dirname(abs)), basename(abs));
    } catch {
      return false;
    }
  }
  let root: string;
  try {
    root = realpathSync(cwd);
  } catch {
    root = resolve(cwd);
  }
  return !isInside(root, real);
}

/**
 * Why a guest run may not call `toolName` with `input` in `cwd`, or undefined when it may. Only the guest tools
 * (and inspa's MCP read tools); every path must name a file that is not secret, not behind a symlink out of the
 * project, and (for a write) not one of the host's settings. The rest of the checks (inside `cwd`, a scoped run's
 * files) stay with the adapter's own guard.
 */
export function guestToolRefusal(toolName: string, input: Record<string, unknown>, cwd: string): string | undefined {
  const scope = guestToolScope();
  if (scope.mcpTools.includes(toolName)) return undefined;
  if (!scope.tools.includes(toolName)) {
    return `This is a guest's run: it may only read and edit files (${scope.tools.join(", ")}); ${toolName} is not allowed.`;
  }
  let paths = 0;
  for (const key of PATH_KEYS) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== "string") return `${key} must be a string`;
    paths++;
    if (isSecretPath(value, cwd)) return secretPathRefusal(value);
    const abs = resolve(cwd, value);
    if (linksOut(cwd, abs)) return secretPathRefusal(value);
    if (WRITE_TOOLS.has(toolName)) {
      const refusal = guestWriteRefusal(value, cwd);
      if (refusal) return refusal;
    }
  }
  if (paths === 0) return `This is a guest's run: ${toolName} must name a file inside the project.`;
  return undefined;
}

/**
 * An adapter's refusal of a sandbox it can't honour: the run is not started (#240, "refuse rather than run
 * unsandboxed"). `why` says what is missing.
 */
export class SandboxUnavailable extends Error {
  constructor(agent: string, sandbox: string, why: string) {
    super(`${agent} can't run this as a ${sandbox}'s run: ${why}. It was not started, so nothing ran without the sandbox.`);
    this.name = "SandboxUnavailable";
  }
}

/** Throw `SandboxUnavailable` when `sandbox` is set but is not one this code knows (a newer client's value). */
export function assertKnownSandbox(agent: string, sandbox: unknown): asserts sandbox is RunSandbox | undefined {
  if (sandbox === undefined) return;
  if (!(RUN_SANDBOXES as readonly unknown[]).includes(sandbox)) throw new SandboxUnavailable(agent, String(sandbox), "it doesn't know that sandbox");
}
