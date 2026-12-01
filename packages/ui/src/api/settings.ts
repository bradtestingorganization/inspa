// Agent settings (`/api/settings`, #524): provider and models from `.inspa/settings.json`.
import type { Http } from "./http.js";

/** Agent settings (#524), as `GET /api/settings` returns them. */
export interface AgentSettingsInfo {
  /** What `.inspa/settings.json` says (missing fields = defaults). `costCaps`: dollars a day per agent (#314, C10). */
  settings: { provider?: string; model?: string; optionsModel?: string; planModel?: string; costCaps?: Record<string, number>; liveUrl?: string };
  /** What each run actually uses: env over the file over the defaults; `env` = which ones the env set. */
  resolved: {
    provider: string;
    edit: string;
    options: string;
    plan: string;
    env: { provider?: string; model?: string; optionsModel?: string; planModel?: string };
  };
  providers: Array<{ id: string; label: string; available: boolean; note?: string; models: Array<{ id: string; hint: string }> }>;
}

export type AgentSettingsPatch = Partial<Record<"provider" | "model" | "optionsModel" | "planModel" | "liveUrl", string>> & {
  /** Merged per agent (#314): `{ claude: 5 }` sets one cap, `{ claude: null }` removes it, `null` removes them all. */
  costCaps?: Record<string, number | null> | null;
};

/** `GET /api/mcp/status` (#314, C10; protocol `McpStatusReplySchema`): whether `inspa mcp` runs for this project. */
export interface McpStatusInfo {
  state: "running" | "stopped";
  /** The connected MCP clients' names (`claude-code`, `cursor`). */
  clients: string[];
  /** Agent config files in the project that start `inspa mcp`. */
  configured: string[];
  /** The command an agent runs to start it. */
  command: string;
}

export interface SettingsApi {
  /** Agent settings (#524): provider and models from `.inspa/settings.json` (`GET /api/settings`). */
  getSettings?(): Promise<AgentSettingsInfo>;
  /** Agent settings (#524): save a patch (`PUT /api/settings`); `""` resets a field. Resolves with the new state. */
  saveSettings?(patch: AgentSettingsPatch): Promise<AgentSettingsInfo>;
  /** inspa's MCP server for this project (#314, `GET /api/mcp/status`). */
  getMcpStatus?(): Promise<McpStatusInfo>;
}

export function settingsApi({ call }: Http): SettingsApi {
  return {
    async getSettings() {
      return call<AgentSettingsInfo>("/api/settings");
    },
    async saveSettings(patch) {
      return call<AgentSettingsInfo>("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
    },
    async getMcpStatus() {
      return call<McpStatusInfo>("/api/mcp/status");
    },
  };
}
