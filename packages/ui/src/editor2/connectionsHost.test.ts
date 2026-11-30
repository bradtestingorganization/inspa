// Settings › Connections host (#586, C10): /api/settings becomes the agents list, the default agent and the cost caps;
// the default agent saves as `provider`, a cost cap as `costCaps` (#314); /api/mcp/status is the MCP server's state.
import { describe, expect, it, vi } from "vitest";
import type { AgentSettingsInfo, McpStatusInfo } from "../api.js";
import { COST_CAP_TOO_LOW, connectionsCommands, connectionsInfo } from "./connectionsHost.js";

const PROVIDERS: AgentSettingsInfo["providers"] = [
  { id: "claude", label: "Claude Code (your login)", available: true, models: [] },
  { id: "openai", label: "OpenAI Codex (your login or API key)", available: true, models: [] },
  { id: "fake", label: "Fake agent (tests)", available: true, models: [] },
];

function info(provider: string, envProvider?: string, costCaps?: Record<string, number>): AgentSettingsInfo {
  return {
    settings: costCaps ? { costCaps } : {},
    resolved: { provider, edit: "default", options: "default", plan: "default", env: envProvider ? { provider: envProvider } : {} },
    providers: PROVIDERS,
  };
}

const mcp = (state: McpStatusInfo["state"]): McpStatusInfo => ({ state, clients: [], configured: [], command: "inspa mcp" });

describe("connectionsInfo", () => {
  it("lists Claude Code and Codex, with the provider in use as the default", () => {
    const c = connectionsInfo(info("claude"));
    expect(c.agents.map((a) => a.name)).toEqual(["Claude Code", "Codex"]);
    expect(c.defaultAgent).toBe("claude");
    expect(c.agents.every((a) => a.connected)).toBe(true);
    expect(c.agents[0]?.detail).toBe("Runs your prompts by default");
    expect(c.mcp).toBe("unknown");
    expect(c.costCaps).toEqual({});
  });

  it("shows the fake agent only while it is the one in use, and says when INSPA_AGENT pins it", () => {
    const c = connectionsInfo(info("fake", "fake"));
    const fake = c.agents.find((a) => a.id === "fake");
    expect(fake).toMatchObject({ name: "Fake agent", connected: true });
    expect(fake?.detail).toContain("INSPA_AGENT");
    expect(c.defaultAgent).toBe("fake");
  });

  it("carries the saved cost caps and the MCP server's state", () => {
    const c = connectionsInfo(info("claude", undefined, { claude: 5, openai: 2.5 }), mcp("running"));
    expect(c.costCaps).toEqual({ claude: 5, openai: 2.5 });
    expect(c.mcp).toBe("running");
    expect(connectionsInfo(info("claude"), mcp("stopped")).mcp).toBe("stopped");
  });
});

describe("connectionsCommands", () => {
  it("loads through getSettings and saves the default agent as provider", async () => {
    const getSettings = vi.fn(async () => info("claude"));
    const saveSettings = vi.fn(async () => info("openai"));
    const c = connectionsCommands({ getSettings, saveSettings });
    expect((await c.loadConnections!()).defaultAgent).toBe("claude");
    await c.saveSettings!({ defaultAgent: "openai" });
    expect(saveSettings).toHaveBeenCalledWith({ provider: "openai" });
  });

  it("saves a cost cap as costCaps for that one agent", async () => {
    const saveSettings = vi.fn(async () => info("claude", undefined, { claude: 5 }));
    const c = connectionsCommands({ getSettings: async () => info("claude"), saveSettings });
    await c.saveSettings!({ costCap: { agent: "claude", dollars: 5 } });
    expect(saveSettings).toHaveBeenCalledWith({ costCaps: { claude: 5 } });
  });

  it("removes one agent's cap with null when its field is emptied", async () => {
    const saveSettings = vi.fn(async () => info("claude"));
    const c = connectionsCommands({ getSettings: async () => info("claude", undefined, { claude: 5 }), saveSettings });
    await c.saveSettings!({ costCap: { agent: "claude", dollars: null } });
    expect(saveSettings).toHaveBeenCalledWith({ costCaps: { claude: null } });
  });

  it("refuses a cap of $0 plainly without calling the daemon, and passes the daemon's refusal through", async () => {
    const saveSettings = vi.fn(async () => {
      throw new Error("The daily cost cap for claude must be more than $0 and at most $10000");
    });
    const c = connectionsCommands({ getSettings: async () => info("claude"), saveSettings });
    await expect(c.saveSettings!({ costCap: { agent: "claude", dollars: 0 } })).rejects.toThrow(COST_CAP_TOO_LOW);
    expect(saveSettings).not.toHaveBeenCalled();
    await expect(c.saveSettings!({ costCap: { agent: "claude", dollars: 20_000 } })).rejects.toThrow(/at most/);
  });

  it("reads the MCP status, and still loads when that route fails or is missing", async () => {
    const getSettings = async () => info("claude");
    const saveSettings = async () => info("claude");
    expect((await connectionsCommands({ getSettings, saveSettings, getMcpStatus: async () => mcp("running") }).loadConnections!()).mcp).toBe("running");
    const failing = connectionsCommands({ getSettings, saveSettings, getMcpStatus: () => Promise.reject(new Error("404 Not Found")) });
    expect((await failing.loadConnections!()).mcp).toBe("unknown");
    expect((await connectionsCommands({ getSettings, saveSettings }).loadConnections!()).mcp).toBe("unknown");
  });

  it("offers nothing when the api has no settings calls", () => {
    expect(connectionsCommands({})).toEqual({});
  });
});
