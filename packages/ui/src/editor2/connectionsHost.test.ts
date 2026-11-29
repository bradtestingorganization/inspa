// Settings › Connections host (#586, C10): /api/settings becomes the agents list and the default agent; the default
// agent saves as `provider`; a cost cap is refused with a plain reason until the daemon stores it (#314).
import { describe, expect, it, vi } from "vitest";
import type { AgentSettingsInfo } from "../api.js";
import { COST_CAP_NOT_STORED, connectionsCommands, connectionsInfo } from "./connectionsHost.js";

const PROVIDERS: AgentSettingsInfo["providers"] = [
  { id: "claude", label: "Claude Code (your login)", available: true, models: [] },
  { id: "openai", label: "OpenAI Codex (your login or API key)", available: true, models: [] },
  { id: "fake", label: "Fake agent (tests)", available: true, models: [] },
];

function info(provider: string, envProvider?: string): AgentSettingsInfo {
  return {
    settings: {},
    resolved: { provider, edit: "default", options: "default", plan: "default", env: envProvider ? { provider: envProvider } : {} },
    providers: PROVIDERS,
  };
}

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

  it("refuses a cost cap with a plain reason instead of pretending it was saved", async () => {
    const saveSettings = vi.fn(async () => info("claude"));
    const c = connectionsCommands({ getSettings: async () => info("claude"), saveSettings });
    await expect(c.saveSettings!({ costCap: { agent: "claude", dollars: 5 } })).rejects.toThrow(COST_CAP_NOT_STORED);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("offers nothing when the api has no settings calls", () => {
    expect(connectionsCommands({})).toEqual({});
  });
});
