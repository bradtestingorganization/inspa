/**
 * Settings › Agents › Client in the new editor (#278, master doc › PANEL-Actions P2-4): the host side of
 * `commands.loadClients` and `commands.pickClient`, over `GET /api/workspaces` and `POST /api/workspaces/current`
 * (the contract on #278). A daemon without workspaces answers 404, so both give null and nothing is drawn.
 *
 * After a pick, the session's `client` is mirrored from the answer, so the project island, its popover and the locked
 * Agents rows follow at once. Only `id`, `name`, the agent and the rules line reach the editor; never a key.
 */
import type { ClientInfo, ClientsInfo, EditorCommands } from "@inspa/editor";
import type { WorkspacesApi, WorkspacesInfo } from "../api.js";

/**
 * The client this project runs under (#278), from `GET /api/workspaces`: its name, the agent it sets and its house rules
 * in one line. Null when the server has no workspaces (404) or the project is under none: nothing is drawn.
 */
export function clientOf(info: WorkspacesInfo | null): ClientInfo | null {
  const w = info?.current ? info.workspaces.find((x) => x.id === info.current) : undefined;
  if (!w) return null;
  const agent = [w.provider, w.model].filter(Boolean).join(" · ");
  return {
    name: w.name,
    ...(agent ? { agent } : {}),
    ...(w.rulesSummary ? { rules: w.rulesSummary } : {}),
  };
}

/** The daemon's workspaces in the editor's words: "claude · opus" for the agent, the rules line as is. */
export function clientsInfo(w: WorkspacesInfo): ClientsInfo {
  return {
    current: w.current,
    clients: w.workspaces.map((x) => {
      const agent = [x.provider, x.model].filter(Boolean).join(" · ");
      return {
        id: x.id,
        name: x.name,
        ...(agent ? { agent } : {}),
        ...(x.rulesSummary ? { rules: x.rulesSummary } : {}),
      };
    }),
  };
}

/** The sentence a refused pick shows: the daemon's own one line (an ApiError carries its `error`) when it sends one. */
function reason(e: unknown): string {
  return e instanceof Error && e.message.trim() ? e.message : "Couldn't change the client. Try again.";
}

export function clientCommands(api: WorkspacesApi, mirror: (patch: { client: ClientInfo | null }) => void): Pick<EditorCommands, "loadClients" | "pickClient"> {
  const { getWorkspaces, setCurrentWorkspace } = api;
  if (!getWorkspaces || !setCurrentWorkspace) return {};
  return {
    loadClients: async () => {
      const w = await getWorkspaces();
      // #1014: the daemon answers 200 with an empty list when the user keeps no clients; that draws no Client
      // section, as a daemon without workspaces (404) does.
      return w && w.workspaces.length ? clientsInfo(w) : null;
    },
    pickClient: async (id) => {
      let w: WorkspacesInfo | null;
      try {
        w = await setCurrentWorkspace(id);
      } catch (e) {
        throw new Error(reason(e), { cause: e });
      }
      mirror({ client: clientOf(w) });
      return w ? clientsInfo(w) : null;
    },
  };
}
