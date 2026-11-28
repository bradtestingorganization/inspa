// Agent settings (`/api/settings`, #524): provider and models from `.inspa/settings.json`.
import type { Http } from "./http.js";

/** Agent settings (#524), as `GET /api/settings` returns them. */
export interface AgentSettingsInfo {
  /** What `.inspa/settings.json` says (missing fields = defaults). */
  settings: { provider?: string; model?: string; optionsModel?: string; planModel?: string };
  /** What each run actually uses: env over the file over the defaults; `env` = which ones the env set. */
  resolved: { provider: string; edit: string; options: string; plan: string; env: { provider?: string; model?: string; optionsModel?: string; planModel?: string } };
  providers: Array<{ id: string; label: string; available: boolean; note?: string; models: Array<{ id: string; hint: string }> }>;
}

export type AgentSettingsPatch = Partial<Record<"provider" | "model" | "optionsModel" | "planModel", string>>;

export interface SettingsApi {
  /** Agent settings (#524): provider and models from `.inspa/settings.json` (`GET /api/settings`). */
  getSettings?(): Promise<AgentSettingsInfo>;
  /** Agent settings (#524): save a patch (`PUT /api/settings`); `""` resets a field. Resolves with the new state. */
  saveSettings?(patch: AgentSettingsPatch): Promise<AgentSettingsInfo>;
}

export function settingsApi({ call }: Http): SettingsApi {
  return {
    async getSettings() {
      return call<AgentSettingsInfo>("/api/settings");
    },
    async saveSettings(patch) {
      return call<AgentSettingsInfo>("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
    },
  };
}
