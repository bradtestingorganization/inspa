/**
 * Core's adapter picker, `getAgent` and `getAgentFor` (agent/index.ts), for the Claude, Codex and Cursor adapters.
 * These cases stay in core when the adapters' own tests moved to @inspa/agents (#200, part 2t): the picker reads
 * core's settings, so it is core's until the scheduler moves. Split out of claude-warm.test.ts (#1371),
 * cursor.test.ts (#597) and provider.test.ts (#241) without a change. No real agent is called.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ANTHROPIC_PROVIDER, type AgentProviderConfig, type ClaudeAgent, CursorAgent, type EditTask, type OpenAIAgent } from "@inspa/agents";
import { getAgent, getAgentFor } from "./index.js";

const BEDROCK: AgentProviderConfig = { kind: "bedrock", region: "eu-west-1", profile: "design-team" };
const VERTEX: AgentProviderConfig = { kind: "vertex", projectId: "acme-design-42", region: "us-east5" };
const AZURE: AgentProviderConfig = { kind: "azure-openai", endpoint: "https://acme-ai.openai.azure.com", deployment: "gpt-6-sol-prod" };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-get-agent-"));
  await writeFile(join(dir, "App.tsx"), "export const App = () => <h1>Hi</h1>;\n");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const task = (): EditTask => ({ prompt: "make it pop", context: { target: { file: "App.tsx", line: 1, component: "App" } } });

describe("the warm Claude agent (#1371)", () => {
  it("getAgent keeps it off unless INSPA_WARM_AGENT=1, and then only for the edit role", () => {
    const warmOf = (a: unknown) => (a as { options: { warm?: boolean } }).options.warm;
    const before = process.env.INSPA_WARM_AGENT;
    try {
      delete process.env.INSPA_WARM_AGENT;
      expect(warmOf(getAgent("claude", { warm: true }))).toBeUndefined();
      process.env.INSPA_WARM_AGENT = "0";
      expect(warmOf(getAgent("claude", { warm: true }))).toBeUndefined();
      process.env.INSPA_WARM_AGENT = "1";
      expect(warmOf(getAgent("claude", { warm: true }))).toBe(true);
      expect(warmOf(getAgent("claude"))).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env.INSPA_WARM_AGENT;
      else process.env.INSPA_WARM_AGENT = before;
    }
  });
});

describe("CursorAgent (no real CLI: a stubbed spawner, #597)", () => {
  it("is picked by getAgent('cursor') with the model; unknown names still throw", () => {
    expect(getAgent("cursor")).toBeInstanceOf(CursorAgent);
    expect(getAgent(" Cursor ").name).toBe("cursor");
    expect((getAgent("cursor", { model: "sonnet-4.5" }) as CursorAgent).model).toBe("sonnet-4.5");
    expect((getAgent("cursor", { model: "default" }) as CursorAgent).model).toBeUndefined();
    expect(() => getAgent("cursorr")).toThrow(/Unknown INSPA_AGENT.*cursor/);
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
    await expect(broken.plan!({ prompt: "x", n: 2, context: task().context }, { cwd: dir })).rejects.toMatchObject({
      kind: "auth",
      hint: expect.stringContaining("projectId"),
    });
    expect(getAgentFor(dir, "edit", { ...env, INSPA_AGENT: "fake" }).name).toBe("fake");
  });
});
