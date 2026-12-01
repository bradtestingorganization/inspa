/**
 * Settings › Connections in the new editor (#586, master doc › v2 screens › C10 Settings, connections): the host side
 * of `commands.loadConnections` and `commands.saveSettings`, over the daemon's `/api/settings` (#524) and
 * `/api/mcp/status` (#314).
 *
 *   Agents        one per provider in the catalog the daemon sends (Claude Code, Codex; the fake agent only while it
 *                 is the one in use, as in tests). The provider every run uses is the default.
 *   Default agent saved as `provider` in `.inspa/settings.json`. When INSPA_AGENT pins it, the row says so.
 *   Cost caps     `costCaps` in `.inspa/settings.json` (#314), dollars a day per agent, merged one agent at a time.
 *   MCP server    running or stopped, from `GET /api/mcp/status`; "unknown" when the daemon can't say.
 *   Extensions    none listed until the engine lists `inspa/extensions/` (#314).
 */
import type { ConnectionsInfo, EditorCommands, SettingsPatch } from "@inspa/editor";
import type { AgentSettingsInfo, McpStatusInfo, SettingsApi } from "../api.js";

/** What C10 calls each provider. Unknown ids keep the daemon's label. */
const NAMES: Readonly<Record<string, string>> = { claude: "Claude Code", openai: "Codex", fake: "Fake agent" };

/** The reason a cap of $0 or less is refused before it reaches the daemon, shown as is. */
export const COST_CAP_TOO_LOW = "A daily cost cap must be more than $0";

export function connectionsInfo(s: AgentSettingsInfo, mcp?: McpStatusInfo | null): ConnectionsInfo {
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
  return {
    agents,
    defaultAgent: using,
    costCaps: { ...s.settings.costCaps },
    ...(s.settings.liveUrl ? { liveUrl: s.settings.liveUrl } : {}),
    mcp: mcp?.state ?? "unknown",
    extensions: [],
  };
}

export function connectionsCommands(api: SettingsApi): Pick<EditorCommands, "loadConnections" | "saveSettings"> {
  const { getSettings, saveSettings, getMcpStatus } = api;
  if (!getSettings || !saveSettings) return {};
  return {
    loadConnections: async () => {
      // The MCP status is a nice-to-have: an older daemon without the route still shows Connections.
      const [settings, mcp] = await Promise.all([getSettings(), getMcpStatus ? getMcpStatus().catch(() => null) : null]);
      return connectionsInfo(settings, mcp);
    },
    saveSettings: async (patch: SettingsPatch) => {
      if (patch.costCap) {
        const { agent, dollars } = patch.costCap;
        // An emptied field removes that one cap: the daemon merges `null` per agent (#314).
        if (dollars === null) await saveSettings({ costCaps: { [agent]: null } });
        else if (!(dollars > 0)) throw new Error(COST_CAP_TOO_LOW);
        else await saveSettings({ costCaps: { [agent]: dollars } });
      }
      if (patch.defaultAgent) await saveSettings({ provider: patch.defaultAgent });
      if (patch.liveUrl !== undefined) await saveSettings({ liveUrl: patch.liveUrl ?? "" });
    },
  };
}
