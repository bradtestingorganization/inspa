// Client workspaces (#278, master doc › PANEL-Actions P2-4): a freelancer's or agency's clients, each with its own agent
// settings and house rules. The engine keeps them (and their keys); the editor only lists them and says which one this
// project runs under. A server without them (404, or an answer that isn't a workspace list) gives `null`: draw nothing.
import { ApiError, type Http } from "./http.js";

/** One client, as `GET /api/workspaces` lists it. Never a key: keys stay with the daemon (Connections). */
export interface ClientWorkspace {
  id: string;
  name: string;
  /** The agent provider this client's runs use (`claude`, `openai`, …), when it sets one. */
  provider?: string;
  /** The model this client's runs use, when it sets one. */
  model?: string;
  /** One line about the client's house rules, when it has any. */
  rulesSummary?: string;
}

/** `GET /api/workspaces` and `POST /api/workspaces/current`: the clients, and which one this project is under. */
export interface WorkspacesInfo {
  /** The client this project runs under; null = the project's own settings. */
  current: string | null;
  workspaces: ClientWorkspace[];
}

export interface WorkspacesApi {
  /** The clients (`GET /api/workspaces`); null when the server has no workspaces (404). */
  getWorkspaces?(): Promise<WorkspacesInfo | null>;
  /** Put this project under a client, or none (`POST /api/workspaces/current { id }`); resolves with the new state, null on 404. */
  setCurrentWorkspace?(id: string | null): Promise<WorkspacesInfo | null>;
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

/**
 * The server's answer as `WorkspacesInfo`, or null when it isn't one (a dev server's HTML page, an old engine). Only the
 * fields above are kept, so a field the server should never send (a key) never reaches the editor's state.
 */
export function parseWorkspaces(body: unknown): WorkspacesInfo | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.workspaces)) return null;
  const workspaces: ClientWorkspace[] = [];
  for (const w of b.workspaces) {
    if (!w || typeof w !== "object") continue;
    const r = w as Record<string, unknown>;
    const id = text(r.id);
    const name = text(r.name);
    if (!id || !name || workspaces.some((x) => x.id === id)) continue;
    const provider = text(r.provider);
    const model = text(r.model);
    const rulesSummary = text(r.rulesSummary);
    workspaces.push({ id, name, ...(provider ? { provider } : {}), ...(model ? { model } : {}), ...(rulesSummary ? { rulesSummary } : {}) });
  }
  const current = typeof b.current === "string" && workspaces.some((w) => w.id === b.current) ? b.current : null;
  return { current, workspaces };
}

export function workspacesApi({ call, postJson }: Http): WorkspacesApi {
  const orNull = async (p: Promise<unknown>): Promise<WorkspacesInfo | null> => {
    try {
      return parseWorkspaces(await p);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  };
  return {
    getWorkspaces: () => orNull(call("/api/workspaces")),
    setCurrentWorkspace: (id) => orNull(postJson("/api/workspaces/current", { id })),
  };
}
