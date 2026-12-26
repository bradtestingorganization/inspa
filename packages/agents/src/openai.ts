/**
 * OpenAIAgent (#530): drives OpenAI Codex through the Codex SDK for TypeScript
 * (`@openai/codex-sdk`, Apache-2.0), which runs the Codex CLI that ships with it on the
 * user's own ChatGPT login (`npx codex login`) or `OPENAI_API_KEY` / `CODEX_API_KEY`.
 * No key lives in this repo.
 *
 * Same contract as `ClaudeAgent`: the same prompt (`buildClaudePrompt`), the same
 * `EditResult` (changed files, headline via `splitHeadline`), a `maxTurns` guard and
 * planning that returns the same JSON directions answer.
 *
 * Sandboxing: Codex has no per-tool permission callback like Claude's `canUseTool`, so the
 * run is confined by Codex's own OS sandbox instead: `workspace-write` with the working
 * directory set to `cwd` (no network, no web search, `/tmp` and `$TMPDIR` not writable,
 * never asks for approval), and `read-only` for planning. On top of that every file change
 * Codex reports is checked against `cwd`, and a change outside it fails the run.
 *
 * Guest runs (#240, guest-sandbox.ts) are refused before they start, on every platform (`SandboxUnavailable`).
 * Codex can't be told to use no shell, and it reports a command or a file change only once it has started or
 * applied it, so nothing can stop a guest's `cp .env src/leak.txt` before it runs, and its workspace-write
 * sandbox reads the whole disk. The pieces for a later guest mode stay, unit-tested: `codexClientOptions(env,
 * "guest")` (network off, `guestEnv`, commands get the core env only) and `codexGuestRefusal` (what a guest's
 * run may not do). Turn guest runs on only once there is a gate before each call and a restore of the files
 * when a guest's run is stopped. Claude, which refuses a call before it runs, is the agent for guest runs.
 *
 * The SDK is loaded lazily on first use, so tests and the FakeAgent never load it. Tests
 * inject a `codex` stub instead (see `OpenAIAgentOptions.codex`).
 *
 * Azure OpenAI (#241, provider.ts): with the `azure-openai` provider picked, the client gets a Codex
 * `model_provider` for the endpoint and runs the deployment as its model; Codex reads the key from the
 * user's environment variable (`env_key`), so inspa never passes it on.
 */
import { execFile } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { formatSourceLabel, type Effort } from "@inspa/protocol";
import { buildPlanPrompt } from "./plan.js";
import type { PlanRequest } from "./plan-requests.js";
import { buildClaudePrompt } from "./claude.js";
import { type EditPromptOptions } from "./prompt.js";
import { splitHeadline } from "./headline.js";
import { isInside, resolveInside } from "./paths.js";
import { AgentError, withAgentErrors } from "./errors.js";
import { ProviderConfigError, providerEnv, providerFor, type AgentProviderConfig, type CodexProviderConfig } from "./provider.js";
import { codexExtraServers, type ExtraServer } from "./extra-servers.js";
import { codexLookServer, LOOK_TURNS, type LookServer } from "./look-tools.js";
import { OPEN_MAX_TURNS, runWithModes, SCOPED_MAX_TURNS, ScopedRunIncomplete, type ModeAttempt } from "./mode.js";
import { throwIfAborted } from "./adapter.js";
import { codexUsage } from "./usage.js";
import { assertKnownSandbox, guestEnv, guestWriteRefusal, isSecretPath, SandboxUnavailable, secretPathRefusal, type RunSandbox } from "./guest-sandbox.js";
import { OPEN_PLAN_GUEST_UNAVAILABLE } from "./open-run.js";
import type { AgentAdapter, AgentEvent, EditResult, EditTask, RunOptions } from "./adapter.js";
import type { AgentUsage } from "./types.js";

export const OPENAI_SDK = "@openai/codex-sdk";

/** One model the Settings sheet (#524) offers for the OpenAI provider. */
export interface OpenAIModel {
  /** Model id passed to Codex (`default` = don't pass one; Codex uses the user's configured default). */
  id: string;
  /** One-line hint for the picker. */
  hint: string;
  /** True for the entry used when nothing is chosen. */
  default?: boolean;
}

/** The id meaning "whatever Codex itself defaults to" (the user's `~/.codex/config.toml`, else Codex's own default). */
export const OPENAI_DEFAULT_MODEL = "default";

/**
 * Static model list for the Settings sheet (no network call at UI load). Taken from the
 * model catalog bundled with Codex 0.167.0 (the listed models, in Codex's own priority
 * order). Any other id can still be typed into the custom field.
 */
export const OPENAI_MODELS: readonly OpenAIModel[] = [
  { id: OPENAI_DEFAULT_MODEL, hint: "Your Codex default (from ~/.codex/config.toml)", default: true },
  { id: "gpt-6.1-sol", hint: "Latest workhorse model for coding and everyday work" },
  { id: "gpt-6-astra", hint: "Frontier intelligence for the most demanding work (slowest)" },
  { id: "gpt-6-sol", hint: "Previous generation workhorse model" },
  { id: "gpt-6-luna", hint: "Fast and affordable; a good pick for options" },
  { id: "gpt-6.1-terra", hint: "GPT-6.1 Terra Codex model" },
];

/** `undefined` for "use Codex's default" (empty, or the `default` alias); otherwise the trimmed id. */
export function openaiModelId(model: string | undefined): string | undefined {
  const id = model?.trim();
  return !id || id.toLowerCase() === OPENAI_DEFAULT_MODEL ? undefined : id;
}

// ---- The subset of the Codex SDK that OpenAIAgent uses (so tests can stub it). ----

export type CodexInput = string | Array<{ type: "text"; text: string } | { type: "local_image"; path: string }>;

/** The subset of Codex `ThreadItem`s OpenAIAgent reads. */
export type CodexItem =
  | { id: string; type: "agent_message"; text: string }
  | { id: string; type: "reasoning"; text: string }
  | { id: string; type: "command_execution"; command: string; status: string; exit_code?: number; aggregated_output?: string }
  | { id: string; type: "file_change"; changes: Array<{ path: string; kind: "add" | "delete" | "update" }>; status: "completed" | "failed" }
  | { id: string; type: "mcp_tool_call"; server: string; tool: string; status: string }
  | { id: string; type: "web_search"; query: string }
  | { id: string; type: "todo_list"; items: Array<{ text: string; completed: boolean }> }
  | { id: string; type: "error"; message: string };

/** The subset of Codex `ThreadEvent`s OpenAIAgent reads. */
export type CodexEvent =
  | { type: "thread.started"; thread_id: string }
  | { type: "turn.started" }
  | { type: "turn.completed"; usage?: unknown }
  | { type: "turn.failed"; error: { message: string } }
  | { type: "item.started" | "item.updated" | "item.completed"; item: CodexItem }
  | { type: "error"; message: string };

/** Codex `ThreadOptions` as Inspa sets them. */
export interface CodexThreadOptions {
  model?: string;
  /** How much it thinks before it answers. Left out: what the person's Codex is set to. */
  modelReasoningEffort?: Effort;
  /** Left out, with `networkAccessEnabled`, when a permission profile sets the sandbox (`codexKeyFileProfile`). */
  sandboxMode?: "read-only" | "workspace-write";
  workingDirectory: string;
  skipGitRepoCheck: boolean;
  approvalPolicy: "never";
  networkAccessEnabled?: boolean;
  webSearchMode: "disabled";
}

export interface CodexThreadLike {
  runStreamed(input: CodexInput, turnOptions?: { signal?: AbortSignal }): Promise<{ events: AsyncIterable<CodexEvent> }>;
}

/** The subset of the SDK's `Codex` class (an instance) that OpenAIAgent uses. */
export interface CodexLike {
  startThread(options: CodexThreadOptions): CodexThreadLike;
}

/**
 * Codex CLI config Inspa adds on every run: keep the workspace-write sandbox to `cwd`
 * only (no `/tmp`, no `$TMPDIR`), with no network.
 */
export const CODEX_CONFIG = {
  sandbox_workspace_write: { exclude_tmpdir_env_var: true, exclude_slash_tmp: true, network_access: false },
} as const;

/**
 * Guest runs (#240): the same sandbox (network stays off), and any command Codex starts inherits only the core
 * variables (PATH, HOME, ...), never a key. Codex itself gets `guestEnv` (`codexClientOptions`).
 */
export const CODEX_GUEST_CONFIG = {
  ...CODEX_CONFIG,
  shell_environment_policy: { inherit: "core" },
} as const;

export interface OpenAIAgentOptions {
  /** Model id. `default`/empty = the user's Codex default. With an Azure provider, the deployment runs instead. */
  model?: string;
  /** How much the model thinks. Default: what the person's Codex is set to. */
  effort?: Effort;
  /** Maximum agent steps (commands, file changes, tool calls) per run. Default 30. */
  maxTurns?: number;
  /** Inject the Codex client (tests use a stub; production loads the SDK lazily). */
  codex?: CodexLike;
  /** Inject `new Codex(options)` (tests assert on the options; production loads the SDK lazily). */
  createCodex?: (options: CodexClientOptions) => CodexLike;
  /** The cloud the model calls go through (#241). Azure OpenAI applies; any other means Codex's own login. */
  provider?: AgentProviderConfig;
  /** The saved provider can't be used (#241): every run fails with its plain fix instead of starting. */
  providerError?: ProviderConfigError;
  /** The env keys and the Azure key variable are read from. Default: `process.env`. */
  env?: Record<string, string | undefined>;
  /** The Codex executable (#1390), read on every run; undefined leaves it to the SDK (the one it ships with). */
  executable?: () => string | undefined;
  /** Default: `process.platform`. */
  platform?: NodeJS.Platform;
  /** Files outside the project that hold a sign-in of Inspa's: left out of what Codex can read, like its server file. */
  privateFiles?: () => string[];
}

/** Options for the SDK's `new Codex(...)`. */
export interface CodexClientOptions {
  /** `CODEX_CONFIG` (`CODEX_GUEST_CONFIG` for a guest's run, #240), plus the Azure `model_provider` (#241). */
  config: (typeof CODEX_CONFIG | typeof CODEX_GUEST_CONFIG | ((typeof CODEX_CONFIG | typeof CODEX_GUEST_CONFIG) & CodexProviderConfig)) & {
    /** Inspa's looking tools, for a run (look-tools.ts). */
    mcp_servers?: Record<string, object>;
    /** What a command Codex runs doesn't see. */
    shell_environment_policy?: { inherit?: string; exclude?: string[] };
    /** Codex's own Windows sandbox, when the user never picked one. */
    windows?: { sandbox: "elevated" };
  };
  /** API key for `codex exec`; the SDK passes it to the CLI as `CODEX_API_KEY`. */
  apiKey?: string;
  /** Guest runs (#240): the CLI's whole environment (the SDK then does not inherit `process.env`). */
  env?: Record<string, string>;
  /** The Codex executable the user already has (#1390, find-agent.ts); the SDK's own when left out. */
  codexPathOverride?: string;
  /** Raw `--config key=value` lines (`codexKeyFileProfile`). */
  configOverrides?: string[];
}

/**
 * `new Codex(...)` options from the environment. `codex exec` reads only `CODEX_API_KEY`,
 * never `OPENAI_API_KEY`, so a documented `OPENAI_API_KEY` is passed on as the SDK's
 * `apiKey` (which the SDK sets as `CODEX_API_KEY` for the CLI). `CODEX_API_KEY` wins
 * when both are set; with neither, Codex uses its own login (`codex login`).
 *
 * A guest's run (#240) gets `CODEX_GUEST_CONFIG` and `env: guestEnv(env, "openai")`: the CLI sees PATH, HOME,
 * the locale and Codex's own sign-in, and nothing else of the host's environment. (`OpenAIAgent` refuses guest
 * runs for now, before this is built; see the header.)
 *
 * With the Azure OpenAI provider (#241) the config also names Azure's `model_provider`, and no `apiKey`
 * is passed: Codex reads the Azure key from the provider's `env_key` variable itself. Throws a
 * `ProviderConfigError` when that variable is not set.
 */
export function codexClientOptions(
  env: Record<string, string | undefined> = process.env,
  provider?: AgentProviderConfig,
  sandbox?: RunSandbox,
): CodexClientOptions {
  const p = providerFor("openai", provider);
  if (p.kind === "azure-openai") {
    const { codex } = providerEnv(p, env);
    if (sandbox === "guest") {
      // The Azure key's own variable is the provider's sign-in, so the guest env keeps it (and only it).
      const keyEnv = codex!.config.model_providers.azure.env_key;
      return { config: { ...CODEX_GUEST_CONFIG, ...codex!.config }, env: { ...guestEnv(env, "openai"), [keyEnv]: env[keyEnv]! } };
    }
    return { config: { ...CODEX_CONFIG, ...codex!.config } };
  }
  const apiKey = env.CODEX_API_KEY?.trim() || env.OPENAI_API_KEY?.trim();
  if (sandbox === "guest") return { config: CODEX_GUEST_CONFIG, ...(apiKey ? { apiKey } : {}), env: guestEnv(env, "openai") };
  return { config: CODEX_CONFIG, ...(apiKey ? { apiKey } : {}) };
}

/** The first Codex checked to hold a profile over the user's own `sandbox_mode`; 0.130 won't start with this one. */
const PROFILE_CODEX = [0, 135] as const;

/** True when `codex --version` says it takes a permission profile. */
export function takesProfile(version: string): boolean {
  const m = /(\d+)\.(\d+)\.\d+/.exec(version);
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major > PROFILE_CODEX[0] || (major === PROFILE_CODEX[0] && minor >= PROFILE_CODEX[1]);
}

/** Every `.inspa/server.json` (the running Inspa's address and token) in `cwd` or above it: a design runs in a folder below the project's. */
function serverFilesAbove(cwd: string): string[] {
  const out: string[] = [];
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const file = join(dir, ".inspa", "server.json");
    if (statSync(file, { throwIfNoEntry: false })?.isFile()) out.push(realpathSync(file));
    if (dirname(dir) === dir) return out;
  }
}

/**
 * Codex's shell reads the whole disk, Inspa's own token included, and `sandbox_mode` has no way to leave a file out.
 * This is the same sandbox as a permission profile, less that file and `privateFiles`; undefined when there is none.
 * Codex takes a profile or the older sandbox settings, never both, so a run with one passes no `sandboxMode`.
 */
export function codexKeyFileProfile(cwd: string, mode: "edit" | "plan", privateFiles: readonly string[] = []): string[] | undefined {
  const files = [...serverFilesAbove(cwd), ...privateFiles.filter((f) => statSync(f, { throwIfNoEntry: false })?.isFile()).map((f) => realpathSync(f))];
  if (!files.length) return undefined;
  const rules = [...(mode === "edit" ? [":slash_tmp", ":tmpdir"].map((k) => [k, "read"]) : []), ...files.map((f) => [f, "deny"])];
  const filesystem = rules.map(([key, access]) => `${JSON.stringify(key)}="${access}"`).join(",");
  return [`default_permissions="inspa-chat"`, `permissions.inspa-chat={extends="${mode === "edit" ? ":workspace" : ":read-only"}",filesystem={${filesystem}}}`];
}

/** The Windows sandbox the user picked for Codex (`[windows] sandbox` in its config.toml); undefined when they never did. */
export function codexWindowsSandbox(env: Record<string, string | undefined>): string | undefined {
  let toml: string;
  try {
    toml = readFileSync(join(env.CODEX_HOME?.trim() || join(homedir(), ".codex"), "config.toml"), "utf8");
  } catch {
    return undefined;
  }
  let table = "";
  for (const line of toml.split(/\r?\n/)) {
    const header = /^\s*\[+\s*([^\]]+?)\s*\]/.exec(line);
    if (header) table = header[1]!;
    const set = /^\s*(windows\s*\.\s*)?sandbox\s*=\s*["']([\w-]+)["']/.exec(line);
    if (set && (set[1] ? table === "" : table === "windows")) return set[2];
  }
  return undefined;
}

/** What `exe --version` prints; empty when it can't be run. */
function codexVersion(exe: string): Promise<string> {
  return new Promise((done) => {
    execFile(exe, ["--version"], { timeout: 5000 }, (err, stdout) => done(err ? "" : String(stdout)));
  });
}

const cleanEnv = (env: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));

async function loadCodex(options: CodexClientOptions): Promise<CodexLike> {
  try {
    const mod = (await import(OPENAI_SDK)) as { Codex: new (opts?: CodexClientOptions) => CodexLike };
    return new mod.Codex(options);
  } catch (err) {
    throw new Error(
      `Inspa could not load ${OPENAI_SDK}, which ships with Inspa; its install looks incomplete. ` +
        `Reinstall Inspa, then try again. (${(err as Error).message})`,
      { cause: err },
    );
  }
}

/** Thread options for an edit (`workspace-write`) or a plan (`read-only`) in `cwd`; `profile`: a permission profile sets the sandbox instead. */
export function codexThreadOptions(cwd: string, mode: "edit" | "plan", model?: string, profile = false, effort?: Effort): CodexThreadOptions {
  const id = openaiModelId(model);
  return {
    ...(id ? { model: id } : {}),
    ...(effort ? { modelReasoningEffort: effort } : {}),
    ...(profile ? {} : { sandboxMode: mode === "edit" ? "workspace-write" : "read-only", networkAccessEnabled: false }),
    workingDirectory: cwd,
    skipGitRepoCheck: true,
    approvalPolicy: "never",
    webSearchMode: "disabled",
  };
}

/**
 * Why a guest's run (#240) must stop at this Codex item, or undefined. A command, an MCP tool call or a web
 * search is never a guest's (no shell, no network); a file change must not touch a secret file or the host's
 * settings (`isSecretPath`, `guestWriteRefusal`). Codex reports a command when it starts, inside its own sandbox
 * (no network, writes only in `cwd`, core env only), and Inspa stops the whole run there. Pure, so it is unit-tested.
 */
export function codexGuestRefusal(item: CodexItem, cwd: string): string | undefined {
  const stopped = "so Inspa stopped the run. A guest's run may only read and edit files.";
  if (item.type === "command_execution") return `Codex tried to run \`${item.command}\` in a guest's run, ${stopped}`;
  if (item.type === "mcp_tool_call") return `Codex tried to call ${item.server}: ${item.tool} in a guest's run, ${stopped}`;
  if (item.type === "web_search") return `Codex tried to search the web in a guest's run, ${stopped}`;
  if (item.type === "file_change") {
    for (const change of item.changes) {
      if (isSecretPath(change.path, cwd)) return `${secretPathRefusal(change.path)} Codex changed it anyway, ${stopped}`;
      const refusal = guestWriteRefusal(change.path, cwd);
      if (refusal) return `${refusal} Codex changed it anyway, ${stopped}`;
    }
  }
  return undefined;
}

/** Why Codex refuses a guest's run (#240): what is missing before it can take one. */
export const CODEX_GUEST_UNAVAILABLE =
  "Codex runs a shell command or changes a file before Inspa hears of it, so a guest's run can't be stopped before a shell or file call; use Claude for guests";

/** Items that count as one agent step against `maxTurns`. */
const STEP_ITEMS = new Set(["command_execution", "file_change", "mcp_tool_call", "web_search"]);

/** A shell command that can write a file; reading ones (`sed -n`, `cat a`, `rg`) don't match. */
const WRITING_COMMAND =
  /\bapply_patch\b|>(?!\s*\/dev\/null|&)|\b(?:tee|rm|mv|cp|touch|truncate|install|patch|python3?|node|perl|ruby|npx|prettier)\b|\bsed\b[^|;&]*\s-[a-zA-Z]*i/;
/** How much earlier than its start event a command's write may be: Codex reports a start a moment after it happens. */
const COMMAND_SLACK_MS = 1000;

/**
 * The project files a shell command wrote, root-relative. Codex reports what its patch tool changed, but it also
 * writes through the shell (`apply_patch` inside a longer command, `sed -i`, a script), and says nothing of those
 * files. Unreported, such a write reads as a save by the designer, and the landing check then undoes the whole run.
 * A file counts when the command can write, names it, and it was written (or is gone) since `startedAt`.
 */
export function commandWrites(command: string, cwd: string, startedAt: number): string[] {
  if (!WRITING_COMMAND.test(command)) return [];
  const removed = new Set([...command.matchAll(/\*\*\* Delete File: ([^\n\\]+)/g)].map((m) => m[1]!.trim()));
  const out = new Set<string>();
  for (const word of new Set([...removed, ...command.split(/[\s'"`()<>=;,|&\\]+/)])) {
    if (!/[./]/.test(word) || word.length > 400) continue;
    const abs = resolve(cwd, word);
    if (abs === resolve(cwd) || !isInside(cwd, abs)) continue;
    const stat = statSync(abs, { throwIfNoEntry: false });
    const wrote = stat ? stat.isFile() && stat.mtimeMs >= startedAt - COMMAND_SLACK_MS : removed.has(word);
    if (wrote) out.add(resolveInside(cwd, abs).rel);
  }
  return [...out];
}

/** The run was stopped at its step limit; `wrote` is what it had changed by then. */
class StepLimitError extends Error {
  constructor(
    message: string,
    readonly wrote: string[],
  ) {
    super(message);
  }
}

interface TurnOutcome {
  /** The last agent message (Codex's final response). */
  answer: string;
  /** Files changed inside `cwd`, relative, forward slashes. */
  changed: Set<string>;
  /** `turn.completed`'s usage (#995), when Codex reported it. */
  usage?: unknown;
}

/**
 * Run one Codex turn and read its event stream: forward progress, track file changes
 * (refusing any outside `cwd`), enforce `maxTurns`, and surface failures.
 */
async function runTurn(
  thread: CodexThreadLike,
  input: CodexInput,
  opts: RunOptions,
  maxTurns: number,
  what: "run" | "planning",
  sandbox?: RunSandbox,
): Promise<TurnOutcome> {
  const emit: (e: AgentEvent) => void = opts.onEvent ?? (() => {});
  const cwd = opts.cwd;
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  const changed = new Set<string>();
  const counted = new Set<string>();
  /** When each running command was reported started. */
  const started = new Map<string, number>();
  let answer = "";
  let completed = false;
  let usage: unknown;
  let lastError: string | undefined;
  try {
    const { events } = await thread.runStreamed(input, { signal: abortController.signal });
    for await (const ev of events) {
      if (ev.type === "turn.failed") throw new Error(`OpenAI Codex ${what} failed: ${ev.error.message}`);
      if (ev.type === "turn.completed") {
        completed = true;
        usage = ev.usage;
      }
      // Top-level `error` events are often non-fatal (e.g. "Reconnecting... 2/5" while Codex
      // retries), so they are shown as status; only `turn.failed`, or a stream that ends
      // without `turn.completed`, fails the run.
      if (ev.type === "error") {
        lastError = ev.message;
        emit({ type: "status", message: `Codex: ${ev.message}` });
        continue;
      }
      if (ev.type !== "item.started" && ev.type !== "item.completed") continue;
      const item = ev.item;
      // #240: Codex has no per-tool switch, so a guest's run is stopped at the first thing it may not do.
      const refusal = sandbox === "guest" ? codexGuestRefusal(item, cwd) : undefined;
      if (refusal) {
        abortController.abort();
        throw new Error(refusal);
      }
      if (STEP_ITEMS.has(item.type) && !counted.has(item.id)) {
        counted.add(item.id);
        if (counted.size > maxTurns) {
          abortController.abort();
          throw new StepLimitError(`OpenAI Codex ${what} failed (error_max_turns): stopped after ${maxTurns} steps`, [...changed].sort());
        }
      }
      if (ev.type === "item.started") {
        if (item.type === "command_execution") {
          started.set(item.id, Date.now());
          emit({ type: "tool", tool: "command", message: `Run ${item.command}` });
        } else if (item.type === "mcp_tool_call") emit({ type: "tool", tool: item.tool, message: `${item.server}: ${item.tool}` });
        continue;
      }
      // item.completed
      if (item.type === "agent_message" && item.text) {
        answer = item.text;
        emit({ type: "text", message: item.text });
      } else if (item.type === "file_change" && item.status === "completed") {
        for (const change of item.changes) {
          const abs = resolve(cwd, change.path);
          if (!isInside(cwd, abs)) {
            abortController.abort();
            throw new Error(`OpenAI Codex changed ${change.path}, which is outside the project (${cwd}); refusing the result.`);
          }
          if (what === "planning") {
            abortController.abort();
            throw new Error(`OpenAI Codex tried to change ${change.path} while planning; planning is read-only.`);
          }
          const { rel } = resolveInside(cwd, abs);
          changed.add(rel);
          emit({
            type: "file-changed",
            message: `${change.kind === "add" ? "Creating" : change.kind === "delete" ? "Deleting" : "Editing"} ${rel}`,
            file: rel,
          });
        }
      } else if (item.type === "command_execution" && what === "run") {
        for (const rel of commandWrites(item.command, cwd, started.get(item.id) ?? Date.now())) {
          changed.add(rel);
          emit({ type: "file-changed", message: `Editing ${rel}`, file: rel });
        }
      } else if (item.type === "error") {
        emit({ type: "status", message: `Codex: ${item.message}` });
      }
    }
  } catch (err) {
    // An abort from the caller surfaces as an AbortError, like the other adapters.
    throwIfAborted(opts.signal);
    throw err;
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
  }
  throwIfAborted(opts.signal);
  if (!completed && lastError) throw new Error(`OpenAI Codex ${what} failed: ${lastError}`);
  return { answer, changed, ...(usage !== undefined ? { usage } : {}) };
}

/**
 * Reference images (#269): Codex takes images as local files, so they are written to a
 * fresh temp folder outside the project (removed after the run) and passed before the text.
 */
async function withCodexInput<T>(task: EditTask, prompt: EditPromptOptions, fn: (input: CodexInput) => Promise<T>): Promise<T> {
  const text = buildClaudePrompt(task, prompt);
  if (!task.images?.length) return fn(text);
  const dir = await mkdtemp(join(tmpdir(), "inspa-codex-img-"));
  try {
    const parts: Exclude<CodexInput, string> = [];
    for (const [i, img] of task.images.entries()) {
      const ext = img.mediaType === "image/jpeg" ? "jpg" : img.mediaType.slice("image/".length);
      const path = join(dir, `ref-${i + 1}.${ext}`);
      await writeFile(path, Buffer.from(img.data, "base64"));
      parts.push({ type: "local_image", path });
    }
    parts.push({ type: "text", text });
    return await fn(parts);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export class OpenAIAgent implements AgentAdapter {
  readonly name = "openai";
  constructor(private readonly options: OpenAIAgentOptions = {}) {}

  /** The model id this agent passes to Codex, or `undefined` for Codex's default. Azure (#241): the deployment. */
  get model(): string | undefined {
    const p = this.provider;
    return p.kind === "azure-openai" ? p.deployment : openaiModelId(this.options.model);
  }

  /** The provider this adapter runs through (#241): Azure OpenAI, or `anthropic` (Codex's own login). */
  get provider(): AgentProviderConfig {
    return providerFor("openai", this.options.provider);
  }

  /**
   * A Codex thread for one run (#241: its client is built on every run, so the provider and the env are read fresh).
   * Throws the saved provider's plain fix when it can't be used.
   */
  private async thread(
    cwd: string,
    mode: "edit" | "plan",
    sandbox?: RunSandbox,
    look?: LookServer,
    canAsk = false,
    servers?: readonly ExtraServer[],
  ): Promise<CodexThreadLike> {
    const bad = this.options.providerError;
    if (bad) throw new AgentError(bad.message, "auth", "openai", bad.fix, { cause: bad });
    let options: CodexClientOptions;
    try {
      options = codexClientOptions(this.options.env ?? process.env, this.provider, sandbox);
    } catch (err) {
      if (err instanceof ProviderConfigError) throw new AgentError(err.message, "auth", "openai", err.fix, { cause: err });
      throw err;
    }
    if (this.options.codex) return this.options.codex.startThread(codexThreadOptions(cwd, mode, this.model, false, this.options.effort));
    const exe = this.options.executable?.();
    if (exe) options = { ...options, codexPathOverride: exe };
    // On Windows, Codex runs no command and writes no file until one of its sandboxes is picked. Inspa asks for the
    // "elevated" one, which Windows asks the person to allow once: only that one can leave a file out. The plain one
    // refuses to start with a file left out, and its commands reach the network, so it is used only when they picked it.
    const platform = this.options.platform ?? process.platform;
    const picked = platform === "win32" ? codexWindowsSandbox(this.options.env ?? process.env) : undefined;
    if (platform === "win32" && !picked) options = { ...options, config: { ...options.config, windows: { sandbox: "elevated" } } };
    const canDeny = platform !== "win32" || !picked || picked === "elevated";
    const profile = canDeny ? codexKeyFileProfile(cwd, mode, this.options.privateFiles?.()) : undefined;
    const useProfile = !!profile && (!exe || takesProfile(await codexVersion(exe)));
    if (useProfile) {
      const { sandbox_workspace_write: _legacy, ...config } = options.config;
      options = { ...options, config: config as CodexClientOptions["config"], configOverrides: profile };
    }
    if (look && sandbox === undefined) options = { ...options, config: { ...options.config, mcp_servers: codexLookServer(look, canAsk) } };
    if (servers?.length && sandbox === undefined) {
      const extra = codexExtraServers(servers);
      options = {
        ...options,
        config: {
          ...options.config,
          mcp_servers: { ...options.config.mcp_servers, ...extra.mcp_servers },
          shell_environment_policy: { exclude: Object.keys(extra.env) },
        },
        env: { ...(options.env ?? cleanEnv(this.options.env ?? process.env)), ...extra.env },
      };
    }
    const codex = this.options.createCodex ? this.options.createCodex(options) : await loadCodex(options);
    return codex.startThread(codexThreadOptions(cwd, mode, this.model, useProfile, this.options.effort));
  }

  /** Failures are classified (#1222): `AgentError` with a kind and a one-line fix. */
  run(task: EditTask, opts: RunOptions): Promise<EditResult> {
    return withAgentErrors("openai", () => this.runEdit(task, opts));
  }

  /**
   * Scoped mode (#1370): Codex has no per-tool or per-file switch (its sandbox is the whole
   * `cwd`), so a scoped run is the scoped prompt (the named files, "do not search") and the low
   * step limit; the tool list and the file list are not enforced. Same retry as the open task.
   */
  private async runEdit(task: EditTask, opts: RunOptions): Promise<EditResult> {
    throwIfAborted(opts.signal);
    assertKnownSandbox("OpenAI Codex", task.sandbox);
    // #240: Codex reports a command or a file change only once it has run, so a guest's run can't be held to edit tools.
    if (task.sandbox === "guest") throw new SandboxUnavailable("OpenAI Codex", "guest", CODEX_GUEST_UNAVAILABLE);
    return runWithModes(task, opts, (attempt) => this.attempt(task, attempt, opts));
  }

  private async attempt(task: EditTask, attempt: ModeAttempt, opts: RunOptions): Promise<EditResult> {
    throwIfAborted(opts.signal);
    const emit = opts.onEvent ?? (() => {});
    const scoped = attempt.mode === "scoped" && !!attempt.files;
    const maxTurns = scoped
      ? Math.min(SCOPED_MAX_TURNS + (opts.look ? LOOK_TURNS : 0) + (opts.servers?.length ? LOOK_TURNS : 0), this.options.maxTurns ?? Infinity)
      : (this.options.maxTurns ?? OPEN_MAX_TURNS);
    const prompt: EditPromptOptions = { ...(scoped ? { scopedFiles: attempt.files! } : {}), ...(attempt.retry ? { retry: attempt.retry } : {}) };
    const thread = await this.thread(opts.cwd, "edit", task.sandbox, opts.look, !!opts.ask, opts.servers);
    emit({ type: "status", message: `OpenAI Codex: working on ${formatSourceLabel(task.context.target)}` });
    const {
      answer,
      changed,
      usage: raw,
    } = await withCodexInput(task, prompt, (input) => runTurn(thread, input, opts, maxTurns, "run", task.sandbox)).catch((err: unknown) => {
      if (scoped && err instanceof StepLimitError) throw new ScopedRunIncomplete(`it hit the limit of ${maxTurns} steps`, err.wrote);
      throw err;
    });
    const reply = splitHeadline(answer);
    const usage: AgentUsage | undefined = codexUsage(raw, this.model);
    return {
      changedFiles: [...changed].sort(),
      summary: reply.summary || "OpenAI Codex finished without a summary.",
      ...(reply.headline ? { headline: reply.headline } : {}),
      ...(usage ? { usage } : {}),
    };
  }

  /** Plan N directions read-only; returns Codex's final answer for `parsePlan`. */
  plan(req: PlanRequest, opts: RunOptions): Promise<string> {
    return withAgentErrors("openai", () => this.runPlan(req, opts));
  }

  private runPlan(req: PlanRequest, opts: RunOptions): Promise<string> {
    return this.ask(buildPlanPrompt(req), `planning ${req.n} directions`, opts);
  }

  /**
   * Open run (#1133, OP-5 #1448): the same read-only planning turn, answering open-run.ts's `buildOpenPlanPrompt`
   * with the plan's `PLAN:` lines; `planOpenRun` reads them. Codex may read the whole project but changes nothing
   * (`read-only` sandbox, and a reported file change fails the turn). A guest's prompt is refused before it starts:
   * planning does not run in a guest's sandbox yet.
   */
  planOpen(task: EditTask, prompt: string, opts: RunOptions): Promise<string> {
    return withAgentErrors("openai", async () => {
      assertKnownSandbox("OpenAI Codex", task.sandbox);
      if (task.sandbox === "guest") throw new SandboxUnavailable("OpenAI Codex", "guest", OPEN_PLAN_GUEST_UNAVAILABLE);
      return this.ask(prompt, "finding what to change", opts);
    });
  }

  /** One read-only Codex turn in `cwd` (at most 8 steps, or `opts.turns`); returns its final answer. */
  private async ask(prompt: string, what: string, opts: RunOptions): Promise<string> {
    throwIfAborted(opts.signal);
    const emit = opts.onEvent ?? (() => {});
    const thread = await this.thread(opts.cwd, "plan");
    emit({ type: "status", message: `OpenAI Codex: ${what}` });
    const { answer } = await runTurn(thread, prompt, opts, opts.turns ?? 8, "planning");
    return answer;
  }
}
