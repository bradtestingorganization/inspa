/**
 * Agent providers (#241): Bedrock and Vertex for Claude, Azure OpenAI for Codex. Pure env/config mapping, then the
 * Claude and Codex adapters' built options with stubbed SDKs. No real agent or cloud is called, and no key-shaped
 * literal is written down: the Azure key is built at run time.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeAgent, type QueryFn, type SdkMessage } from "./claude.js";
import { WarmPool, type StartupFn } from "./claude-warm.js";
import { AgentError } from "@inspa/agents";
import { getAgent, getAgentFor } from "./index.js";
import { CODEX_CONFIG, OpenAIAgent, codexClientOptions, type CodexClientOptions, type CodexLike, type CodexThreadOptions } from "./openai.js";
import {
  ANTHROPIC_PROVIDER,
  AZURE_OPENAI_KEY_ENV,
  ProviderConfigError,
  azureCodexConfig,
  parseAgentProvider,
  providerEnv,
  providerFor,
  providerKey,
  providerLabel,
  type AgentProviderConfig,
} from "@inspa/agents";
import type { EditTask } from "./types.js";

/** A value standing in for a key, made at run time (never a committed credential-shaped literal). */
const fakeKey = () => ["test", "azure", "value", String(Date.now())].join("-");

const BEDROCK: AgentProviderConfig = { kind: "bedrock", region: "eu-west-1", profile: "design-team" };
const VERTEX: AgentProviderConfig = { kind: "vertex", projectId: "acme-design-42", region: "us-east5" };
const AZURE: AgentProviderConfig = { kind: "azure-openai", endpoint: "https://acme-ai.openai.azure.com", deployment: "gpt-6-sol-prod" };

describe("parseAgentProvider", () => {
  it("accepts each kind, trims, drops unknown fields and a trailing slash", () => {
    expect(parseAgentProvider({ kind: "anthropic", extra: 1 })).toEqual({ kind: "anthropic" });
    expect(parseAgentProvider({ kind: "bedrock", region: " eu-west-1 " })).toEqual({ kind: "bedrock", region: "eu-west-1" });
    expect(parseAgentProvider({ ...VERTEX })).toEqual(VERTEX);
    expect(parseAgentProvider({ ...AZURE, endpoint: "https://acme-ai.openai.azure.com/", apiVersion: "2025-04-01-preview" })).toEqual({
      ...AZURE,
      apiVersion: "2025-04-01-preview",
    });
  });

  it("names the missing field, with a fix that says what it is", () => {
    const err = (() => {
      try {
        parseAgentProvider({ kind: "vertex", region: "us-east5" });
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(ProviderConfigError);
    expect(err).toMatchObject({ field: "projectId" });
    expect((err as ProviderConfigError).message).toContain('Google Vertex AI needs "projectId"');
    expect((err as ProviderConfigError).fix).toContain("Google Cloud project id");
    expect(() => parseAgentProvider({ kind: "bedrock" })).toThrow(/Amazon Bedrock needs "region"/);
    expect(() => parseAgentProvider({ kind: "azure-openai", endpoint: "https://acme-ai.openai.azure.com" })).toThrow(/"deployment"/);
  });

  it("refuses bad values without repeating them", () => {
    for (const bad of [
      { kind: "bedrock", region: "eu west 1" },
      { kind: "vertex", projectId: "Has Spaces", region: "us-east5" },
      { kind: "azure-openai", endpoint: "http://acme-ai.openai.azure.com", deployment: "d" },
      { kind: "azure-openai", endpoint: "https://acme-ai.openai.azure.com?x=1", deployment: "d" },
      { kind: "azure-openai", endpoint: "https://acme-ai.openai.azure.com", deployment: "d", apiKeyEnv: "lower-case" },
      { kind: "openai-direct" },
      null,
      [],
    ]) {
      let message = "";
      try {
        parseAgentProvider(bad);
      } catch (e) {
        expect(e).toBeInstanceOf(ProviderConfigError);
        message = (e as Error).message;
      }
      expect(message, JSON.stringify(bad)).not.toBe("");
      for (const v of Object.values(bad ?? {})) if (typeof v === "string" && v.length > 3) expect(message).not.toContain(v);
    }
  });
});

describe("providerEnv", () => {
  const base = { PATH: "/usr/bin", HOME: "/home/d", CLAUDE_CODE_USE_VERTEX: "1" };

  it("anthropic: the env unchanged", () => {
    const env = { PATH: "/usr/bin" };
    const out = providerEnv(ANTHROPIC_PROVIDER, env);
    expect(out.env).toBe(env);
    expect(out.codex).toBeUndefined();
  });

  it("bedrock: CLAUDE_CODE_USE_BEDROCK=1 with the region and profile, any Vertex switch cleared", () => {
    const { env, label } = providerEnv(BEDROCK, base);
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/d", CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "eu-west-1", AWS_PROFILE: "design-team" });
    expect(label).toBe("Amazon Bedrock (eu-west-1, profile design-team)");
    expect(base.CLAUDE_CODE_USE_VERTEX).toBe("1"); // the input is not changed
    expect(providerEnv({ kind: "bedrock", region: "eu-west-1" }, { AWS_PROFILE: "own" }).env).toMatchObject({ AWS_PROFILE: "own", AWS_REGION: "eu-west-1" });
  });

  it("vertex: the project and region vars", () => {
    const { env } = providerEnv(VERTEX, { PATH: "/usr/bin", CLAUDE_CODE_USE_BEDROCK: "1" });
    expect(env).toEqual({ PATH: "/usr/bin", CLAUDE_CODE_USE_VERTEX: "1", ANTHROPIC_VERTEX_PROJECT_ID: "acme-design-42", CLOUD_ML_REGION: "us-east5" });
  });

  it("azure-openai: a Codex model_provider naming the endpoint and deployment, the key read from the named env var", () => {
    const env = { PATH: "/usr/bin", [AZURE_OPENAI_KEY_ENV]: fakeKey() };
    const out = providerEnv(AZURE, env);
    expect(out.env).toBe(env);
    expect(out.codex).toEqual({
      model: "gpt-6-sol-prod",
      config: {
        model_provider: "azure",
        model_providers: {
          azure: { name: "Azure OpenAI", base_url: "https://acme-ai.openai.azure.com/openai/v1", env_key: "AZURE_OPENAI_API_KEY", wire_api: "responses" },
        },
      },
    });
    // The key's value is never copied into the config.
    expect(JSON.stringify(out.codex)).not.toContain(env[AZURE_OPENAI_KEY_ENV]);
    // Another variable, an API version and an endpoint with its own path.
    const named = { ...AZURE, apiKeyEnv: "ACME_AZURE_KEY", apiVersion: "2025-04-01-preview" } as const;
    expect(providerEnv(named, { ACME_AZURE_KEY: fakeKey() }).codex?.config.model_providers.azure).toMatchObject({
      base_url: "https://acme-ai.openai.azure.com/openai",
      env_key: "ACME_AZURE_KEY",
      query_params: { "api-version": "2025-04-01-preview" },
    });
    expect(azureCodexConfig({ ...AZURE, endpoint: "https://gw.acme.example/azure/openai/v1" } as never).model_providers.azure.base_url).toBe(
      "https://gw.acme.example/azure/openai/v1",
    );
  });

  it("azure-openai without its key variable: a plain fix naming the variable", () => {
    expect(() => providerEnv(AZURE, { PATH: "/usr/bin" })).toThrow(ProviderConfigError);
    try {
      providerEnv(AZURE, { [AZURE_OPENAI_KEY_ENV]: " " });
    } catch (e) {
      expect((e as ProviderConfigError).fix).toMatch(/^Set AZURE_OPENAI_API_KEY to your Azure OpenAI key/);
    }
  });

  it("labels and keys", () => {
    expect(providerLabel({ kind: "bedrock", region: "eu-west-1" })).toBe("Amazon Bedrock (eu-west-1)");
    expect(providerLabel(VERTEX)).toBe("Google Vertex AI (acme-design-42, us-east5)");
    expect(providerLabel(AZURE)).toBe("Azure OpenAI (gpt-6-sol-prod at acme-ai.openai.azure.com)");
    expect(providerKey({ kind: "bedrock", region: "a1", profile: "p" })).toBe(providerKey({ profile: "p", region: "a1", kind: "bedrock" } as AgentProviderConfig));
  });

  it("each provider serves its own adapter; the other keeps its own login", () => {
    expect(providerFor("claude", BEDROCK)).toBe(BEDROCK);
    expect(providerFor("claude", AZURE)).toEqual(ANTHROPIC_PROVIDER);
    expect(providerFor("openai", AZURE)).toBe(AZURE);
    expect(providerFor("openai", VERTEX)).toEqual(ANTHROPIC_PROVIDER);
    expect(providerFor("fake", BEDROCK)).toEqual(ANTHROPIC_PROVIDER);
  });
});

// ---- The adapters, with stubbed SDKs ----

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-provider-"));
  await writeFile(join(dir, "App.tsx"), "export const App = () => <h1>Hi</h1>;\n");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const task = (): EditTask => ({ prompt: "make it pop", context: { target: { file: "App.tsx", line: 1, component: "App" } } });

/** A `query` stub that records the options of every call and answers with a success. */
function recordingQuery() {
  const calls: Array<Record<string, unknown>> = [];
  const query: QueryFn = ({ options }) => {
    calls.push(options as Record<string, unknown>);
    return (async function* (): AsyncGenerator<SdkMessage> {
      yield { type: "result", subtype: "success", result: "Done." };
    })();
  };
  return { query, calls };
}

describe("ClaudeAgent with a provider", () => {
  const env = { PATH: "/usr/bin", HOME: "/home/d" };

  it("Bedrock: the cold run and the planner start Claude Code with the provider's env", async () => {
    const { query, calls } = recordingQuery();
    const agent = new ClaudeAgent({ query, provider: BEDROCK, env });
    await agent.run(task(), { cwd: dir });
    await agent.plan({ prompt: "x", n: 2, context: task().context }, { cwd: dir });
    expect(calls).toHaveLength(2);
    for (const options of calls) {
      expect(options.env).toEqual({ ...env, CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "eu-west-1", AWS_PROFILE: "design-team" });
    }
  });

  it("Vertex: the project and region reach the run", async () => {
    const { query, calls } = recordingQuery();
    await new ClaudeAgent({ query, provider: VERTEX, env }).run(task(), { cwd: dir });
    expect(calls[0]!.env).toMatchObject({ CLAUDE_CODE_USE_VERTEX: "1", ANTHROPIC_VERTEX_PROJECT_ID: "acme-design-42", CLOUD_ML_REGION: "us-east5" });
  });

  it("anthropic, or a provider for another adapter: no env option, so Claude Code inherits inspa's env as before", async () => {
    for (const provider of [undefined, ANTHROPIC_PROVIDER, AZURE]) {
      const { query, calls } = recordingQuery();
      await new ClaudeAgent({ query, ...(provider ? { provider } : {}), env }).run(task(), { cwd: dir });
      expect("env" in calls[0]!).toBe(false);
    }
  });

  it("the warm agent starts with the provider's env, and is not reused for another provider", async () => {
    const started: Array<Record<string, unknown>> = [];
    const startup: StartupFn = async ({ options }) => {
      started.push(options);
      return { query: () => (async function* () {})(), close: () => {} };
    };
    const pool = new WarmPool();
    try {
      const { query } = recordingQuery();
      new ClaudeAgent({ query, startup, warm: true, pool, provider: VERTEX, env }).prepare({ cwd: dir });
      expect(started).toHaveLength(1);
      expect(started[0]!.env).toMatchObject({ CLAUDE_CODE_USE_VERTEX: "1", ANTHROPIC_VERTEX_PROJECT_ID: "acme-design-42" });
      expect(pool.take(dir, undefined, providerKey(VERTEX))).toBeDefined();
      new ClaudeAgent({ query, startup, warm: true, pool, provider: VERTEX, env }).prepare({ cwd: dir });
      expect(started).toHaveLength(1); // same provider: kept
      new ClaudeAgent({ query, startup, warm: true, pool, provider: BEDROCK, env }).prepare({ cwd: dir });
      expect(started).toHaveLength(2); // another provider: replaced
      expect(pool.take(dir, undefined, providerKey(VERTEX))).toBeUndefined();
    } finally {
      pool.closeAll();
    }
  });

  it("a saved provider that can't be used fails the run with its plain fix, before Claude Code starts", async () => {
    const { query, calls } = recordingQuery();
    let providerError: ProviderConfigError | undefined;
    try {
      parseAgentProvider({ kind: "vertex", region: "us-east5" });
    } catch (e) {
      providerError = e as ProviderConfigError;
    }
    const err = await new ClaudeAgent({ query, providerError }).run(task(), { cwd: dir }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect(err).toMatchObject({ kind: "auth", provider: "claude" });
    expect((err as AgentError).hint).toContain("projectId");
    expect((err as AgentError).hint).not.toMatch(/run `claude`|\/login/);
    expect(calls).toHaveLength(0);
  });
});

describe("OpenAIAgent (Codex) with a provider", () => {
  /** A `new Codex(options)` stub: records the client options and every thread's options, answers with a success. */
  function recordingCodex() {
    const clients: CodexClientOptions[] = [];
    const threads: CodexThreadOptions[] = [];
    const createCodex = (options: CodexClientOptions): CodexLike => {
      clients.push(options);
      return {
        startThread(t) {
          threads.push(t);
          return {
            runStreamed: async () => ({
              events: (async function* () {
                yield { type: "item.completed" as const, item: { id: "1", type: "agent_message" as const, text: "Done." } };
                yield { type: "turn.completed" as const };
              })(),
            }),
          };
        },
      };
    };
    return { createCodex, clients, threads };
  }

  it("Azure: the client config names the endpoint and deployment, no key is passed, and the deployment runs", async () => {
    const key = fakeKey();
    const env = { [AZURE_OPENAI_KEY_ENV]: key, OPENAI_API_KEY: fakeKey() };
    const { createCodex, clients, threads } = recordingCodex();
    const agent = new OpenAIAgent({ createCodex, provider: AZURE, env, model: "gpt-6-luna" });
    await agent.run(task(), { cwd: dir });
    expect(clients).toEqual([
      {
        config: {
          ...CODEX_CONFIG,
          model_provider: "azure",
          model_providers: {
            azure: { name: "Azure OpenAI", base_url: "https://acme-ai.openai.azure.com/openai/v1", env_key: "AZURE_OPENAI_API_KEY", wire_api: "responses" },
          },
        },
      },
    ]);
    expect(JSON.stringify(clients)).not.toContain(key);
    expect(threads[0]!.model).toBe("gpt-6-sol-prod");
    expect(agent.model).toBe("gpt-6-sol-prod");
  });

  it("anthropic (Codex's own login): the client options are as before", async () => {
    const env = { OPENAI_API_KEY: "x" };
    expect(codexClientOptions(env, ANTHROPIC_PROVIDER)).toEqual(codexClientOptions(env));
    expect(codexClientOptions(env, BEDROCK)).toEqual({ config: CODEX_CONFIG, apiKey: "x" });
    const { createCodex, clients, threads } = recordingCodex();
    await new OpenAIAgent({ createCodex, env: {}, model: "gpt-6-luna" }).run(task(), { cwd: dir });
    expect(clients).toEqual([{ config: CODEX_CONFIG }]);
    expect(threads[0]!.model).toBe("gpt-6-luna");
  });

  it("Azure with its key variable unset: the run fails with the plain fix, before Codex starts", async () => {
    const { createCodex, clients } = recordingCodex();
    const err = await new OpenAIAgent({ createCodex, provider: AZURE, env: {} }).run(task(), { cwd: dir }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).hint).toMatch(/^Set AZURE_OPENAI_API_KEY/);
    expect(clients).toHaveLength(0);
  });
});

describe("getAgent / getAgentFor pick up the provider", () => {
  it("passes the provider to the adapter it serves", () => {
    expect((getAgent("claude", { provider: BEDROCK }) as ClaudeAgent).provider).toEqual(BEDROCK);
    expect((getAgent("openai", { provider: AZURE }) as OpenAIAgent).provider).toEqual(AZURE);
    expect((getAgent("claude", { provider: AZURE }) as ClaudeAgent).provider).toEqual(ANTHROPIC_PROVIDER);
  });

  it("reads the user settings file on every call; the fake agent never reads it", async () => {
    const cfg = join(dir, "config");
    const env = { INSPA_CONFIG_DIR: cfg, INSPA_AGENT: "claude" };
    expect((getAgentFor(dir, "edit", env) as ClaudeAgent).provider).toEqual(ANTHROPIC_PROVIDER);
    const { mkdir } = await import("node:fs/promises");
    await mkdir(cfg, { recursive: true });
    await writeFile(join(cfg, "settings.json"), JSON.stringify({ schemaVersion: 1, agentProvider: VERTEX }));
    expect((getAgentFor(dir, "edit", env) as ClaudeAgent).provider).toEqual(VERTEX);
    await writeFile(join(cfg, "settings.json"), JSON.stringify({ schemaVersion: 1, agentProvider: { kind: "vertex", region: "us-east5" } }));
    const broken = getAgentFor(dir, "plan", env);
    await expect(broken.plan!({ prompt: "x", n: 2, context: task().context }, { cwd: dir })).rejects.toMatchObject({ kind: "auth", hint: expect.stringContaining("projectId") });
    expect(getAgentFor(dir, "edit", { ...env, INSPA_AGENT: "fake" }).name).toBe("fake");
  });
});
