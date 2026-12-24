/**
 * Agent settings (#524): which provider and model run the designer's edits, kept per user in
 * `<project>/.inspa/settings.json` (git-ignored scratch state, like the workspace file).
 *
 * `{ schemaVersion: 1, provider?, model?, optionsModel?, planModel?, costCaps? }`:
 * - `provider`: `claude` (Claude Code, your login), `openai` (OpenAI Codex, #530) or `fake` (tests).
 * - `model`: the single-edit model; `optionsModel`: every option worktree of "give me N options";
 *   `planModel`: "Review directions first" (planning). Missing = `default` (the provider's own default;
 *   for Claude, your Claude Code default). `optionsModel` / `planModel` fall back to `model`.
 *
 * The CLI server reads the file on every run, so a change needs no restart. The environment wins
 * over the file: `INSPA_AGENT` picks the provider, `INSPA_MODEL` the edit model (and the
 * fallback for the others), `INSPA_OPTIONS_MODEL` the options model, `INSPA_PLAN_MODEL` the
 * plan model. The fake agent ignores the model (it only records it, for tests).
 *
 * `costCaps` (#314, C10 Settings › Connections): a daily cost cap per agent, in dollars (`{ claude: 5 }`). Each cap
 * is more than 0 and at most `MAX_COST_CAP`. A patch merges per agent: `{ costCaps: { claude: null } }` removes that
 * one cap and `{ costCaps: null }` removes them all. Stored and reported only: no run reads it yet.
 *
 * `lanes` (#144, AG-Runtime › Lease rules › Limits): lanes on, at most this many at once (1 to `MAX_LANES`). A run
 * whose files another run holds then works in its own worktree and lands after; left out, it queues. The daemon's run
 * scheduler reads it each time a run may take a lane, so a change needs no restart.
 *
 * `sessionBudget` (#14, AG-Features › Staying in control › Budgets per run: "per run and per session"): a ceiling on
 * what all the runs of one design session use together, in tokens (a whole number, at least 1) and/or dollars (more
 * than 0, at most `MAX_COST_CAP`). Saved as a whole: a patch replaces it, `null` or `""` removes it. The daemon's run
 * scheduler reads it on every step, so a change needs no restart.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { ensureScratchDir, SCRATCH_DIR } from "./scratch.js";
import { MODEL_SERVICES, OPENAI_MODELS } from "@inspa/agents";
import { isModelService, MODEL_SERVICE_NAMES, type ModelServiceId } from "@inspa/protocol";
import { addedModelServices, readModelService } from "./model-keys.js";
import { readAgentChoice } from "./user-settings.js";

export const SETTINGS_FILE = "settings.json";
export const SETTINGS_SCHEMA_VERSION = 1;

export const PROVIDERS = ["claude", "openai", "fake"] as const;
export type Provider = (typeof PROVIDERS)[number];

/** The model id meaning "the provider's own default" (nothing is passed to the SDK). */
export const DEFAULT_MODEL = "default";

export interface ModelChoice {
  id: string;
  /** What to call it, when that isn't its id. */
  name?: string;
  /** One of a long list to offer first; when none is, all are. */
  pick?: true;
  hint: string;
}

export interface ProviderInfo {
  id: Provider | ModelServiceId;
  label: string;
  /** False = shown greyed ("coming soon"); it can't be picked. */
  available: boolean;
  note?: string;
  models: ModelChoice[];
}

/**
 * The providers and their model lists. Claude: the aliases the Claude Agent SDK accepts (its types
 * export no list of pinned ids, so a pinned id goes in the "custom id" field). OpenAI: the static
 * Codex list from `OPENAI_MODELS` (#530); other ids go in the custom field too.
 */
export const PROVIDER_CATALOG: ProviderInfo[] = [
  {
    id: "claude",
    label: "Claude Code (your login)",
    available: true,
    models: [
      { id: DEFAULT_MODEL, hint: "Your Claude Code default model" },
      { id: "opus", hint: "Most capable, slowest" },
      { id: "sonnet", hint: "Fast and capable: a good pick for options" },
      { id: "haiku", hint: "Fastest and cheapest, for small tweaks" },
    ],
  },
  {
    id: "openai",
    label: "OpenAI Codex (your login or API key)",
    available: true,
    models: OPENAI_MODELS.map(({ id, hint }) => ({ id, hint })),
  },
  {
    id: "fake",
    label: "Fake agent (tests)",
    available: true,
    note: "Deterministic edits for tests and demos; it ignores the model",
    models: [{ id: DEFAULT_MODEL, hint: "Ignored by the fake agent" }],
  },
];

/** {@link PROVIDER_CATALOG} plus the model services the person added, each with its own models. */
export function providerCatalog(env: NodeJS.ProcessEnv = process.env): ProviderInfo[] {
  const added = addedModelServices({ env }).map((id): ProviderInfo => {
    return { id, label: MODEL_SERVICE_NAMES[id], available: true, models: [...readModelService(id, { env })!.models] };
  });
  return [...PROVIDER_CATALOG, ...added];
}

export interface AgentSettings {
  schemaVersion: number;
  provider?: Provider;
  model?: string;
  optionsModel?: string;
  planModel?: string;
  /** Daily cost cap per agent, in dollars (#314, C10). Left out when no agent has one. */
  costCaps?: Partial<Record<Provider, number>>;
  /** DA-6: the API an unmatched request of a frame passes through to (opt-in; never recorded). An http(s) URL. */
  liveUrl?: string;
  /** The package.json script that starts the app, when it is not the one Inspa finds. */
  devScript?: string;
  /** The branch pull requests go into, when it is not the one checked out. */
  baseBranch?: string;
  /** #144: lanes on, at most this many at once. Left out: lanes off (an overlapping run queues). */
  lanes?: number;
  /** #14: the ceiling on all of a design session's runs together. Left out: none. */
  sessionBudget?: { tokens?: number; usd?: number };
}

/** `v` as a session ceiling, or undefined for none; throws for anything else. */
function cleanSessionBudget(v: unknown): AgentSettings["sessionBudget"] {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw new Error('"sessionBudget" must be an object like { "tokens": 200000, "usd": 5 }');
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== "tokens" && k !== "usd") throw new Error('"sessionBudget" takes only "tokens" and "usd"');
  const out: NonNullable<AgentSettings["sessionBudget"]> = {};
  if (o.tokens !== undefined && o.tokens !== null) {
    if (typeof o.tokens !== "number" || !Number.isSafeInteger(o.tokens) || o.tokens < 1)
      throw new Error('"sessionBudget.tokens" must be a whole number of at least 1');
    out.tokens = o.tokens;
  }
  if (o.usd !== undefined && o.usd !== null) {
    if (typeof o.usd !== "number" || !Number.isFinite(o.usd) || o.usd <= 0 || o.usd > MAX_COST_CAP)
      throw new Error(`"sessionBudget.usd" must be more than $0 and at most $${MAX_COST_CAP}`);
    out.usd = o.usd;
  }
  return out.tokens !== undefined || out.usd !== undefined ? out : undefined;
}

/** The most lanes the setting allows (protocol `MAX_LANES`). */
export const MAX_LANES = 8;

/** `v` as a lane count, or undefined for lanes off; throws for anything else. */
function cleanLanes(v: unknown): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_LANES) throw new Error(`"lanes" must be a whole number from 1 to ${MAX_LANES}`);
  return v;
}

/** `v` as a Live URL (http or https, no credentials, no trailing slash), or undefined for nothing; throws for anything else. */
export function cleanLiveUrl(v: unknown): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  let u: URL | undefined;
  try {
    u = typeof v === "string" ? new URL(v.trim()) : undefined;
  } catch {
    u = undefined;
  }
  if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error('"liveUrl" must be an http(s) address like https://api.example.com');
  return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
}

/** The highest daily cap accepted, in dollars: a typo guard, not a policy. */
export const MAX_COST_CAP = 10_000;

/** What runs each kind of agent call, after the file, the env and the defaults. */
export interface ResolvedAgentSettings {
  provider: Provider | ModelServiceId;
  /** Single edits (and every other one-agent run). */
  edit: string;
  /** Each option worktree of "give me N options" (and retry / more like this / combine). */
  options: string;
  /** "Review directions first" (planning the options). */
  plan: string;
  /** Which values the environment set (the UI shows them as locked). */
  env: { provider?: string; model?: string; optionsModel?: string; planModel?: string };
}

export type ModelRole = "edit" | "options" | "plan";

export function settingsPath(root: string): string {
  return path.join(path.resolve(root), SCRATCH_DIR, SETTINGS_FILE);
}

const MODEL_ID = /^[A-Za-z0-9][\w.:@/-]{0,99}$/;

function cleanModel(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || !MODEL_ID.test(v.trim())) {
    throw new Error(`"${field}" must be a model id like "sonnet" or "claude-sonnet-5" (letters, digits, . _ - : / @)`);
  }
  return v.trim();
}

/** Validate settings from the file or the UI. Throws on a bad value. */
export function parseSettings(v: unknown): AgentSettings {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Settings must be a JSON object");
  const o = v as Record<string, unknown>;
  const out: AgentSettings = { schemaVersion: SETTINGS_SCHEMA_VERSION };
  if (o.provider !== undefined && o.provider !== null && o.provider !== "") {
    if (!PROVIDERS.includes(o.provider as Provider)) throw new Error(`"provider" must be one of: ${PROVIDERS.join(", ")}`);
    out.provider = o.provider as Provider;
  }
  for (const k of ["model", "optionsModel", "planModel"] as const) {
    const m = cleanModel(o[k], k);
    if (m) out[k] = m;
  }
  const caps = cleanCostCaps(o.costCaps);
  if (caps) out.costCaps = caps;
  const live = cleanLiveUrl(o.liveUrl);
  if (live) out.liveUrl = live;
  for (const k of ["devScript", "baseBranch"] as const) if (typeof o[k] === "string" && o[k].trim()) out[k] = o[k].trim();
  const lanes = cleanLanes(o.lanes);
  if (lanes) out.lanes = lanes;
  const sessionBudget = cleanSessionBudget(o.sessionBudget);
  if (sessionBudget) out.sessionBudget = sessionBudget;
  return out;
}

/** `costCaps` from the file or a merged patch: agent → dollars a day, to the cent. `null` entries are dropped. */
function cleanCostCaps(v: unknown): AgentSettings["costCaps"] {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw new Error('"costCaps" must be an object of agent → dollars a day');
  const out: Partial<Record<Provider, number>> = {};
  for (const [agent, dollars] of Object.entries(v as Record<string, unknown>)) {
    if (!PROVIDERS.includes(agent as Provider)) throw new Error(`"costCaps" agents must be one of: ${PROVIDERS.join(", ")}`);
    if (dollars === null || dollars === "") continue;
    if (typeof dollars !== "number" || !Number.isFinite(dollars) || dollars <= 0 || dollars > MAX_COST_CAP) {
      throw new Error(`The daily cost cap for ${agent} must be more than $0 and at most $${MAX_COST_CAP}`);
    }
    out[agent as Provider] = Math.round(dollars * 100) / 100;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Read `.inspa/settings.json`; `{ schemaVersion }` (all defaults) when missing or unreadable. */
export function readSettings(root: string): AgentSettings {
  const file = settingsPath(root);
  if (!existsSync(file)) return { schemaVersion: SETTINGS_SCHEMA_VERSION };
  try {
    return parseSettings(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return { schemaVersion: SETTINGS_SCHEMA_VERSION };
  }
}

/**
 * Merge `patch` into the saved settings and write them atomically. A field set to `""` or `null`
 * goes back to its default. Picking a provider that isn't available yet throws.
 */
export async function writeSettings(root: string, patch: unknown): Promise<AgentSettings> {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Settings must be a JSON object");
  const merged: Record<string, unknown> = { ...readSettings(root) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (k === "schemaVersion") continue;
    if (k === "costCaps" && v && typeof v === "object" && !Array.isArray(v)) {
      merged.costCaps = { ...(merged.costCaps as Record<string, unknown> | undefined), ...(v as Record<string, unknown>) };
      continue;
    }
    if (v === null || v === "") delete merged[k];
    else merged[k] = v;
  }
  const next = parseSettings(merged);
  if (next.provider && !PROVIDER_CATALOG.find((p) => p.id === next.provider)?.available) {
    throw new Error(`The ${next.provider} provider isn't available yet`);
  }
  await ensureScratchDir(root);
  await writeFileAtomic(settingsPath(root), JSON.stringify(next, null, 2) + "\n", "utf8");
  return next;
}

/**
 * The provider and models each agent call uses: env over what the person chose over the defaults. The agent chosen on
 * Home or in Settings holds for every project, so it wins over the project's `provider`. A model of another agent
 * (kept from before a switch) is left out.
 */
export function resolveAgentSettings(root: string, env: NodeJS.ProcessEnv = process.env): ResolvedAgentSettings {
  const saved: AgentSettings = readSettings(root);
  const e = (k: string) => {
    const v = env[k]?.trim();
    return v ? v : undefined;
  };
  const envProvider = e("INSPA_AGENT");
  const envModel = e("INSPA_MODEL");
  const envOptions = e("INSPA_OPTIONS_MODEL");
  const envPlan = e("INSPA_PLAN_MODEL");
  const provider = ((envProvider?.toLowerCase() as Provider | undefined) ?? readAgentChoice({ env }) ?? saved.provider ?? "claude") as
    | Provider
    | ModelServiceId;
  // A service's model is the person's, kept with its key: the project's model names another agent's.
  const service = isModelService(provider) ? (readModelService(provider, { env })?.model ?? MODEL_SERVICES[provider].models[0].id) : undefined;
  const own = (model: string | undefined) => {
    if (service) return service;
    const of = PROVIDER_CATALOG.filter((p) => model !== DEFAULT_MODEL && p.models.some((m) => m.id === model));
    return of.length && !of.some((p) => p.id === provider) && provider !== "fake" ? undefined : model;
  };
  const s = { model: own(saved.model), optionsModel: own(saved.optionsModel), planModel: own(saved.planModel) };
  const edit = envModel ?? s.model ?? DEFAULT_MODEL;
  return {
    provider,
    edit,
    options: envOptions ?? (envModel ? envModel : (s.optionsModel ?? s.model ?? DEFAULT_MODEL)),
    plan: envPlan ?? (envModel ? envModel : (s.planModel ?? s.model ?? DEFAULT_MODEL)),
    env: {
      ...(envProvider ? { provider: envProvider } : {}),
      ...(envModel ? { model: envModel } : {}),
      ...(envOptions ? { optionsModel: envOptions } : {}),
      ...(envPlan ? { planModel: envPlan } : {}),
    },
  };
}
