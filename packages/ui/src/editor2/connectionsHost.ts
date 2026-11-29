/**
 * Settings › Connections in the new editor (#586, master doc › v2 screens › C10 Settings, connections): the host side
 * of `commands.loadConnections` and `commands.saveSettings`, over the daemon's `/api/settings` (#524).
 *
 *   Agents        one per provider in the catalog the daemon sends (Claude Code, Codex; the fake agent only while it
 *                 is the one in use, as in tests). The provider every run uses is the default.
 *   Default agent saved as `provider` in `.inspa/settings.json`. When INSPA_AGENT pins it, the row says so.
 *   Cost caps     not stored by `/api/settings` yet (engine gap, #314): saving one rejects with a plain reason instead
 *                 of pretending it was saved.
 *   MCP server    "unknown" until the engine reports its status (#314).
 *   Extensions    none listed until the engine lists `inspa/extensions/` (#314).
 *
 * Wired into EditorHost's commands once PR #707 (which rewrites that file) lands: `...connectionsCommands(api)`.
 */
import type { ConnectionsInfo, EditorCommands, SettingsPatch } from "@inspa/editor";
import type { AgentSettingsInfo, SettingsApi } from "../api.js";

/** What C10 calls each provider. Unknown ids keep the daemon's label. */
const NAMES: Readonly<Record<string, string>> = { claude: "Claude Code", openai: "Codex", fake: "Fake agent" };

/** The reason a cost cap can't be saved yet, shown as is. */
export const COST_CAP_NOT_STORED = "Cost caps aren't saved by this version of inspa yet";

export function connectionsInfo(s: AgentSettingsInfo): ConnectionsInfo {
  const using = s.resolved.provider;
  const pinned = Boolean(s.resolved.env.provider);
  const agents = s.providers
    .filter((p) => p.id !== "fake" || p.id === using)
    .map((p) => ({
      id: p.id,
      name: NAMES[p.id] ?? p.label,
      connected: p.available,
      detail:
        p.id === using
          ? pinned
            ? "Runs your prompts · set by INSPA_AGENT on this computer"
            : "Runs your prompts by default"
          : p.available
            ? "Pick it per prompt"
            : (p.note ?? "Not available yet"),
    }));
  return { agents, defaultAgent: using, costCaps: {}, mcp: "unknown", extensions: [] };
}

export function connectionsCommands(api: SettingsApi): Pick<EditorCommands, "loadConnections" | "saveSettings"> {
  const { getSettings, saveSettings } = api;
  if (!getSettings || !saveSettings) return {};
  return {
    loadConnections: async () => connectionsInfo(await getSettings()),
    saveSettings: async (patch: SettingsPatch) => {
      if (patch.costCap) throw new Error(COST_CAP_NOT_STORED);
      if (patch.defaultAgent) await saveSettings({ provider: patch.defaultAgent });
    },
  };
}
