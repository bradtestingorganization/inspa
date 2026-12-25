import { join, resolve } from "node:path";
import { isModelService, MODEL_SERVICE_IDS, type Effort } from "@inspa/protocol";
import { ClaudeAgent } from "@inspa/agents";
import { CursorAgent } from "@inspa/agents";
import { FAKE_LOCATE_MODES, FakeAgent, type FakeLocate } from "./fake.js";
import { OpenAIAgent } from "@inspa/agents";
import type { AgentAdapter } from "./types.js";
import {
  agentDataDir,
  findAgentExecutable,
  nodeFindAgentDeps,
  type AgentBinary,
  type AgentProviderConfig,
  type ProviderConfigError,
  MODEL_SERVICES,
} from "@inspa/agents";
import { DEFAULT_MODEL, effortFor, readSettings, resolveAgentSettings, type ModelRole } from "../settings.js";
import { modelKeysPath, readModelService } from "../model-keys.js";
import { readAgentProvider, userConfigDir } from "../user-settings.js";

/**
 * The agent executable a run starts (#1390): the user's own install, else the copy "Get Claude Code" fetched into
 * inspa's data folder (find-agent.ts). Read on every run, so an install made while inspa runs is used at once.
 */
export function agentExecutable(bin: AgentBinary): string | undefined {
  return findAgentExecutable(bin, nodeFindAgentDeps(agentDataDir(userConfigDir())))?.path;
}

/** Where Inspa keeps the person's sign-ins (GitHub, Cloud, their MCP servers), model keys (model-keys.ts) and Figma token: no agent may read them. */
const signInFiles = () => [...["github.json", "credentials.json", "mcp-servers.json", "figma.json"].map((f) => join(userConfigDir(), f)), modelKeysPath()];

export const AGENT_NAMES = ["claude", "fake", "openai", "cursor", ...MODEL_SERVICE_IDS] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

/**
 * Pick the agent adapter from `INSPA_AGENT` (or an explicit name):
 * `claude` (default), `openai` (OpenAI Codex, #530), `cursor` (Cursor CLI, #597), `fake`, or a model
 * service the person added a key for (`MODEL_SERVICE_IDS`, model-keys.ts). Unknown names throw.
 *
 * `opts.model` picks the model for providers that take one (#524 threads Settings into it);
 * for `openai` and `cursor`, `INSPA_MODEL` is the fallback.
 *
 * `INSPA_FAKE_DELAY_MS` makes the fake agent wait that long before editing (#256), so
 * demos can watch progress and press Stop.
 *
 * `INSPA_FAKE_HOLD_FILE=<path>` makes the fake agent wait before editing until that file exists,
 * so a test (not a clock) decides when the edit goes on: assert on the running edit, then create
 * the file; delete it to hold the next edit again. Stop ends the hold like it ends the delay, and
 * a hold nobody releases fails the edit after 120 s. The path is made absolute here, against the
 * directory `inspa` was started in, so it means the same file for an option built in a worktree.
 *
 * `INSPA_FAKE_LOCATE=line|child|elsewhere` makes the fake agent get its element wrong (#1592): whatever is at
 * the line number it was told, the first element inside the selected one, or another part of the file; by
 * default (`snippet`) it finds the element by the source it was shown, like a real agent. `fake:by-line`,
 * `fake:child`, `fake:elsewhere`, `fake:stale` and `fake:silent` in a prompt do it for one run (fake.ts).
 *
 * `INSPA_FAKE_FAIL_FILE=<path>` makes the fake agent fail while that file exists and names a failure
 * (`FAKE_FAIL_MODES` in fake.ts: `auth`, `not-installed`, `rate-limited`, `model-unavailable`, `timeout`,
 * `crash`, `no-change`), so a test can fail an edit, delete the file, and watch the retry succeed (#1509).
 */
export function getAgent(name: string | undefined = process.env.INSPA_AGENT, opts: GetAgentOptions = {}): AgentAdapter {
  const key = (name ?? "").trim().toLowerCase() || "claude";
  // #524: `default` (or nothing) = the provider's own default, so no model is passed on.
  const model = opts.model && opts.model !== DEFAULT_MODEL ? opts.model : undefined;
  // #241: the cloud provider; each adapter applies only the one it serves (provider.ts `providerFor`).
  const provider = { ...(opts.provider ? { provider: opts.provider } : {}), ...(opts.providerError ? { providerError: opts.providerError } : {}) };
  const effort = opts.effort ? { effort: opts.effort } : {};
  switch (key) {
    case "claude":
      // #1371: the warm agent is opt-in (`INSPA_WARM_AGENT=1`) until it has been trialled on real edits;
      // without it every edit runs cold, as before.
      return new ClaudeAgent({
        ...(model ? { model } : {}),
        ...effort,
        ...(opts.warm && process.env.INSPA_WARM_AGENT === "1" ? { warm: true } : {}),
        ...provider,
        executable: () => agentExecutable("claude"),
      });
    case "openai":
      // `default` is mapped to Codex's own default by `openaiModelId`; INSPA_MODEL is the fallback (#530).
      return new OpenAIAgent({
        model: opts.model ?? process.env.INSPA_MODEL,
        ...effort,
        ...provider,
        executable: () => agentExecutable("codex"),
        privateFiles: signInFiles,
      });
    case "cursor":
      // `default` is mapped to Cursor's own default by `cursorModelId` (#597).
      return new CursorAgent({ model: opts.model ?? process.env.INSPA_MODEL });
    case "fake":
      return new FakeAgent({ ...fakeOptions(), ...(model ? { model } : {}) });
    default:
      if (isModelService(key)) {
        // Claude Code on another company's model, with the key the person added (model-keys.ts).
        const saved = readModelService(key, { env: opts.env ?? process.env });
        return new ClaudeAgent({
          model: model ?? saved?.model ?? MODEL_SERVICES[key].models[0].id,
          ...effort,
          service: { id: key, key: saved?.key ?? "", ...(saved?.address !== undefined ? { address: saved.address } : {}) },
          executable: () => agentExecutable("claude"),
        });
      }
      throw new Error(`Unknown INSPA_AGENT ${JSON.stringify(name)}; expected one of: ${AGENT_NAMES.join(", ")}`);
  }
}

export interface GetAgentOptions {
  /** Where the person's settings folder is found from. Default: `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Model id or alias (#524); `default` or omitted = the provider's default. The fake agent only records it. */
  model?: string;
  /** How much the model thinks before it answers; omitted = its own default. The fake and Cursor agents take none. */
  effort?: Effort;
  /**
   * Warm agent (#1371): let the adapter keep its agent alive between single edits in one project
   * folder (Claude only; the others ignore it). `getAgentFor` sets it for the `edit` role.
   */
  warm?: boolean;
  /** The cloud the model calls go through (#241): Bedrock or Vertex for Claude, Azure OpenAI for Codex. */
  provider?: AgentProviderConfig;
  /** The saved provider can't be used (#241): the agent's runs fail with its plain fix. */
  providerError?: ProviderConfigError;
}

/**
 * The agent for one kind of run (#524), from `.inspa/settings.json` under `root` and the env
 * (`INSPA_AGENT`, `INSPA_MODEL`, `INSPA_OPTIONS_MODEL`, `INSPA_PLAN_MODEL`), and the cloud provider
 * from the user settings file (#241, user-settings.ts). Read on every call, so a settings change
 * applies to the next run without a restart.
 */
export function getAgentFor(root: string, role: ModelRole, env: NodeJS.ProcessEnv = process.env): AgentAdapter {
  const s = resolveAgentSettings(root, env);
  const name = (s.provider ?? "").trim().toLowerCase();
  // #241: only the adapters a provider can serve read the user settings file; the fake agent never does.
  const provider = name === "claude" || name === "openai" ? cloudProviderFor(root, env) : {};
  // #1371: only single edits use the warm agent; options and plans run cold.
  return getAgent(s.provider, {
    env,
    model: s[role],
    ...effortOption(root, s.provider, s[role], env),
    ...(role === "edit" ? { warm: true } : {}),
    ...provider,
  });
}

function effortOption(root: string, provider: Parameters<typeof effortFor>[1], model: string, env: NodeJS.ProcessEnv): Pick<GetAgentOptions, "effort"> {
  const { run } = effortFor(root, provider, model, readSettings(root).effort, env);
  return run ? { effort: run } : {};
}

/**
 * The cloud provider (#241) for runs in `root`: the user's saved provider.
 */
function cloudProviderFor(root: string, env: NodeJS.ProcessEnv): Pick<GetAgentOptions, "provider" | "providerError"> {
  const p = readAgentProvider({ env });
  return p.ok ? { provider: p.provider } : { providerError: p.error };
}

/** Whether `name` is an adapter this Inspa can run (`AGENT_NAMES`; case and spaces ignored). */
export function isAgentName(name: string): boolean {
  return (AGENT_NAMES as readonly string[]).includes(name.trim().toLowerCase());
}

/**
 * The adapter for a guest's run (#198, Decisions › Guest agents): the agent the guest chose (`command.agent`),
 * run on the host's machine, in the guest sandbox the edit task asks for.
 *  - `INSPA_AGENT` in the host's env pins every run, guests' included: it already wins over the host's own settings,
 *    and it is how tests and demos run the fake agent, so a guest's pick never starts a real agent there. The step is
 *    then credited to the adapter that really ran.
 *  - The host's saved edit model applies only when the guest picked the host's own provider (a Claude alias means
 *    nothing to Codex); otherwise the provider's own default.
 *  - The host's cloud provider (#241: Bedrock, Vertex, Azure) applies as it does to the host's own runs.
 *  - Never the warm agent (#1371): a sandboxed guest run doesn't share a live agent with the host's runs.
 * Throws on a name that isn't one of `AGENT_NAMES` (check with {@link isAgentName} first).
 */
export function getGuestAgent(root: string, name: string, env: NodeJS.ProcessEnv = process.env): AgentAdapter {
  const s = resolveAgentSettings(root, env);
  if (s.env.provider) return getAgentFor(root, "edit", env);
  const key = name.trim().toLowerCase();
  if (!isAgentName(key)) throw new Error(`The host's Inspa can't run the agent ${JSON.stringify(name)}; pick one of: ${AGENT_NAMES.join(", ")}`);
  const provider = key === "claude" || key === "openai" ? cloudProviderFor(root, env) : {};
  const own = s.provider === key;
  return getAgent(key, { env, model: own ? s.edit : DEFAULT_MODEL, ...(own ? effortOption(root, s.provider, s.edit, env) : {}), ...provider });
}

function fakeOptions(): { delayMs?: number; holdFile?: string; failFile?: string; locate?: FakeLocate } {
  const ms = Number(process.env.INSPA_FAKE_DELAY_MS);
  const locate = process.env.INSPA_FAKE_LOCATE?.trim().toLowerCase();
  if (locate && !(FAKE_LOCATE_MODES as readonly string[]).includes(locate)) {
    throw new Error(`Unknown INSPA_FAKE_LOCATE ${JSON.stringify(locate)}; expected one of: ${FAKE_LOCATE_MODES.join(", ")}`);
  }
  const hold = process.env.INSPA_FAKE_HOLD_FILE?.trim();
  const fail = process.env.INSPA_FAKE_FAIL_FILE?.trim();
  return {
    ...(Number.isFinite(ms) && ms > 0 ? { delayMs: Math.min(ms, 600_000) } : {}),
    ...(hold ? { holdFile: resolve(hold) } : {}),
    ...(fail ? { failFile: resolve(fail) } : {}),
    ...(locate ? { locate: locate as FakeLocate } : {}),
  };
}
