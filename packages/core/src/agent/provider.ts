/**
 * Agent providers (#241, master doc › PANEL-Actions › P0-6 "No CLI needed"): which cloud an agent's model
 * calls go through. A designer whose company buys Claude through Amazon Bedrock or Google Vertex AI, or
 * OpenAI through Azure, runs agents on that account instead of a personal Claude or ChatGPT login.
 *
 *  - `anthropic`: the adapter's own login (Claude Code or Codex sign-in, or an API key). Nothing changes.
 *  - `bedrock` / `vertex`: the Claude adapter (`claude.ts`, `claude-warm.ts`) sets Claude Code's own switches
 *    (`CLAUDE_CODE_USE_BEDROCK=1` + `AWS_REGION` / `AWS_PROFILE`, `CLAUDE_CODE_USE_VERTEX=1` +
 *    `ANTHROPIC_VERTEX_PROJECT_ID` + `CLOUD_ML_REGION`) in the env of the Claude Code process it starts.
 *    The cloud's own credentials (an AWS profile, `gcloud auth application-default login`) are found by
 *    Claude Code the usual way.
 *  - `azure-openai`: the Codex adapter (`openai.ts`) adds a Codex `model_provider` naming the endpoint and the
 *    deployment. The key stays in the user's environment variable (`AZURE_OPENAI_API_KEY` unless the
 *    provider names another): Codex reads it from there (`env_key`); inspa never copies or stores it.
 *
 * One provider is picked per person, in the per-user settings file (`user-settings.ts`), never in the
 * project, so account ids and keys never land in a repo. A provider applies to the adapter it serves
 * (`providerAgent`); the other adapter keeps its own login.
 *
 * Everything here is pure: the env goes in and comes out, nothing is read from disk or the network.
 * `@inspa/protocol`'s `AgentProviderSchema` describes the same shape for the local API.
 */

export const AGENT_PROVIDER_KINDS = ["anthropic", "bedrock", "vertex", "azure-openai"] as const;
export type AgentProviderKind = (typeof AGENT_PROVIDER_KINDS)[number];

/** One provider, as saved in the user settings file and sent by the local API. */
export type AgentProviderConfig =
  | { kind: "anthropic" }
  | { kind: "bedrock"; region: string; profile?: string }
  | { kind: "vertex"; projectId: string; region: string }
  | { kind: "azure-openai"; endpoint: string; deployment: string; apiVersion?: string; apiKeyEnv?: string };

export const ANTHROPIC_PROVIDER: AgentProviderConfig = Object.freeze({ kind: "anthropic" });

/** The environment variable Codex reads the Azure OpenAI key from when the provider names none. */
export const AZURE_OPENAI_KEY_ENV = "AZURE_OPENAI_API_KEY";

/** The adapter each provider serves (`AGENT_NAMES` in agent/index.ts); `anthropic` serves both with their own login. */
export function providerAgent(p: AgentProviderConfig): "claude" | "openai" | undefined {
  if (p.kind === "bedrock" || p.kind === "vertex") return "claude";
  if (p.kind === "azure-openai") return "openai";
  return undefined;
}

/** The provider `agent` runs through: `p` when it serves that adapter, else the adapter's own login. */
export function providerFor(agent: string, p: AgentProviderConfig | undefined): AgentProviderConfig {
  return p && providerAgent(p) === agent ? p : ANTHROPIC_PROVIDER;
}

/**
 * A provider that can't be used as saved: `message` says what is wrong in plain words (never the
 * value, which could be anything a person pasted) and `fix` is the one thing to do about it.
 */
export class ProviderConfigError extends Error {
  override readonly name = "ProviderConfigError";
  constructor(
    message: string,
    readonly fix: string,
    /** The field that is missing or wrong, when it is one field. */
    readonly field?: string,
  ) {
    super(message);
  }
}

const KIND_NAMES: Record<AgentProviderKind, string> = {
  anthropic: "Anthropic",
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
  "azure-openai": "Azure OpenAI",
};

/** What each field is, for the fix line. */
const FIELD_HINTS: Record<string, string> = {
  region: "the cloud region, like eu-west-1 or us-east5",
  profile: "the AWS profile name from ~/.aws/config",
  projectId: "your Google Cloud project id, like my-project-123",
  endpoint: "your Azure OpenAI endpoint, like https://my-resource.openai.azure.com",
  deployment: "the name of your model deployment in Azure",
  apiVersion: "the Azure OpenAI API version, like 2025-04-01-preview",
  apiKeyEnv: "the name of the environment variable that holds your Azure OpenAI key, like AZURE_OPENAI_API_KEY",
};

const FIELD_RULES: Record<string, RegExp> = {
  region: /^[a-z0-9][a-z0-9-]{1,39}$/,
  profile: /^[\w.@+-]{1,64}$/,
  // Google Cloud project ids, domain-scoped ones (`example.com:my-project`) included.
  projectId: /^[a-z0-9][a-z0-9.:-]{1,62}[a-z0-9]$/,
  deployment: /^[\w.-]{1,64}$/,
  apiVersion: /^[\w.-]{1,40}$/,
  apiKeyEnv: /^[A-Z_][A-Z0-9_]{0,63}$/,
};

const SETTINGS_FIX = "pick the provider again in Settings › Agent provider";

function fieldError(kind: AgentProviderKind, field: string, problem: "missing" | "invalid"): ProviderConfigError {
  const name = KIND_NAMES[kind];
  const what = FIELD_HINTS[field] ?? field;
  return new ProviderConfigError(
    problem === "missing" ? `${name} needs "${field}" (${what}), and it isn't set.` : `${name}'s "${field}" isn't valid: it should be ${what}.`,
    `Set "${field}" to ${what}: ${SETTINGS_FIX}.`,
    field,
  );
}

/**
 * Check a provider from the settings file or the local API. Throws a {@link ProviderConfigError}
 * naming the first missing or bad field. Strings are trimmed; unknown fields are dropped.
 */
export function parseAgentProvider(v: unknown): AgentProviderConfig {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw new ProviderConfigError("The agent provider must be a JSON object with a \"kind\".", `Choose a provider: ${SETTINGS_FIX}.`, "kind");
  }
  const o = v as Record<string, unknown>;
  const kind = o.kind;
  if (typeof kind !== "string" || !(AGENT_PROVIDER_KINDS as readonly string[]).includes(kind)) {
    throw new ProviderConfigError(
      `The agent provider's "kind" must be one of: ${AGENT_PROVIDER_KINDS.join(", ")}.`,
      `Choose a provider: ${SETTINGS_FIX}.`,
      "kind",
    );
  }
  const k = kind as AgentProviderKind;
  const str = (field: string, required: boolean): string | undefined => {
    const raw = o[field];
    if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
      if (required) throw fieldError(k, field, "missing");
      return undefined;
    }
    if (typeof raw !== "string") throw fieldError(k, field, "invalid");
    const s = raw.trim();
    const rule = FIELD_RULES[field];
    if (rule && !rule.test(s)) throw fieldError(k, field, "invalid");
    return s;
  };
  switch (k) {
    case "anthropic":
      return { kind: "anthropic" };
    case "bedrock": {
      const region = str("region", true)!;
      const profile = str("profile", false);
      return { kind: "bedrock", region, ...(profile ? { profile } : {}) };
    }
    case "vertex": {
      const projectId = str("projectId", true)!;
      const region = str("region", true)!;
      return { kind: "vertex", projectId, region };
    }
    case "azure-openai": {
      const endpoint = str("endpoint", true)!;
      if (!isHttpsUrl(endpoint)) throw fieldError(k, "endpoint", "invalid");
      const deployment = str("deployment", true)!;
      const apiVersion = str("apiVersion", false);
      const apiKeyEnv = str("apiKeyEnv", false);
      return {
        kind: "azure-openai",
        endpoint: endpoint.replace(/\/+$/, ""),
        deployment,
        ...(apiVersion ? { apiVersion } : {}),
        ...(apiKeyEnv ? { apiKeyEnv } : {}),
      };
    }
  }
}

function isHttpsUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash;
  } catch {
    return false;
  }
}

/** One line naming the provider for sign-in status: `Amazon Bedrock (eu-west-1)`. Holds no key. */
export function providerLabel(p: AgentProviderConfig): string {
  switch (p.kind) {
    case "anthropic":
      return "Anthropic";
    case "bedrock":
      return `Amazon Bedrock (${p.profile ? `${p.region}, profile ${p.profile}` : p.region})`;
    case "vertex":
      return `Google Vertex AI (${p.projectId}, ${p.region})`;
    case "azure-openai":
      return `Azure OpenAI (${p.deployment} at ${new URL(p.endpoint).host})`;
  }
}

/** The env var the Azure OpenAI key is read from. */
export function azureKeyEnv(p: Extract<AgentProviderConfig, { kind: "azure-openai" }>): string {
  return p.apiKeyEnv ?? AZURE_OPENAI_KEY_ENV;
}

/** Codex config for the Azure provider: the `model_provider` Codex talks to. Values only, no key. */
export interface CodexProviderConfig {
  model_provider: "azure";
  model_providers: {
    azure: {
      name: string;
      base_url: string;
      env_key: string;
      wire_api: "responses";
      query_params?: { "api-version": string };
    };
  };
}

export interface ProviderEnv {
  /** The env for the agent's process: the one passed in, plus or minus the provider's switches. */
  env: Record<string, string | undefined>;
  /** The Azure provider: Codex config to merge into the client's, and the deployment to run as the model. */
  codex?: { config: CodexProviderConfig; model: string };
  /** {@link providerLabel}. */
  label: string;
}

/** Claude Code's provider switches: the ones a provider sets, so a stale one from the user's shell is cleared. */
const CLAUDE_PROVIDER_VARS = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "ANTHROPIC_VERTEX_PROJECT_ID", "CLOUD_ML_REGION"];

/**
 * The env (and, for Azure, the Codex config) an agent's process needs to run through `provider`. Pure.
 *
 * `anthropic` returns `env` itself, unchanged. Bedrock and Vertex return a copy with Claude Code's switches
 * set (any other provider's switch cleared). Azure returns `env` unchanged plus the Codex config; it throws
 * a {@link ProviderConfigError} when the key's environment variable is not set, because Codex would only
 * fail later with a bare 401.
 */
export function providerEnv(provider: AgentProviderConfig, env: Record<string, string | undefined>): ProviderEnv {
  const label = providerLabel(provider);
  switch (provider.kind) {
    case "anthropic":
      return { env, label };
    case "bedrock": {
      const out = withoutVars(env, CLAUDE_PROVIDER_VARS);
      out.CLAUDE_CODE_USE_BEDROCK = "1";
      out.AWS_REGION = provider.region;
      if (provider.profile) out.AWS_PROFILE = provider.profile;
      return { env: out, label };
    }
    case "vertex": {
      const out = withoutVars(env, CLAUDE_PROVIDER_VARS);
      out.CLAUDE_CODE_USE_VERTEX = "1";
      out.ANTHROPIC_VERTEX_PROJECT_ID = provider.projectId;
      out.CLOUD_ML_REGION = provider.region;
      return { env: out, label };
    }
    case "azure-openai": {
      const keyEnv = azureKeyEnv(provider);
      if (!env[keyEnv]?.trim()) {
        throw new ProviderConfigError(
          `Azure OpenAI reads your key from ${keyEnv}, and it isn't set.`,
          `Set ${keyEnv} to your Azure OpenAI key (Azure portal › your resource › Keys and Endpoint), then restart inspa.`,
          "apiKeyEnv",
        );
      }
      return { env, label, codex: { config: azureCodexConfig(provider), model: provider.deployment } };
    }
  }
}

/** The Codex `model_provider` for an Azure OpenAI resource (see Codex's docs on Azure). */
export function azureCodexConfig(p: Extract<AgentProviderConfig, { kind: "azure-openai" }>): CodexProviderConfig {
  const url = new URL(p.endpoint);
  // A bare resource endpoint gets Azure's OpenAI path: the v1 API needs no api-version; an older,
  // dated API version lives under /openai. An endpoint that already has a path is used as it is.
  const path = url.pathname.replace(/\/+$/, "");
  const base = path ? `${url.origin}${path}` : `${url.origin}/openai${p.apiVersion ? "" : "/v1"}`;
  return {
    model_provider: "azure",
    model_providers: {
      azure: {
        name: "Azure OpenAI",
        base_url: base,
        env_key: azureKeyEnv(p),
        wire_api: "responses",
        ...(p.apiVersion ? { query_params: { "api-version": p.apiVersion } } : {}),
      },
    },
  };
}

/**
 * A stable key for "the same provider", so a warm Claude agent started on one provider is never reused
 * for another (claude-warm.ts).
 */
export function providerKey(p: AgentProviderConfig): string {
  return JSON.stringify(p, Object.keys(p).sort());
}

function withoutVars(env: Record<string, string | undefined>, vars: readonly string[]): Record<string, string | undefined> {
  const out = { ...env };
  for (const v of vars) delete out[v];
  return out;
}
