/** The editor's side of Home: the other projects its menu switches to, and what is saved to the project's context. */
import type { AddedContext, ContextInput, EditorCommands, RecentProject } from "@inspa/editor";

type Fetch = typeof fetch;

async function call<T>(f: Fetch, path: string, init?: RequestInit): Promise<T> {
  const res = await f(path, init ? { ...init, headers: { "content-type": "application/json" } } : undefined);
  const body = (await res.json().catch(() => ({}))) as T & {
    reason?: string;
    error?: string;
  };
  if (!res.ok) throw new Error(body.reason ?? body.error ?? `Home couldn't reach ${path} (${res.status})`);
  return body;
}

/** Where the project daemon lists the launcher's recent projects (asked of engine on #1087; until then a 404). */
export const HOME_RECENTS_PATH = "/api/home/recents";

const FRAMEWORK: Record<string, string> = { vite: "Vite", next: "Next.js", static: "HTML/CSS" };

/**
 * The projects the project popover can switch to: the launcher's recent projects (its `recents.json`, filled
 * on every open the launcher starts), newest first, without the open one and without folders that are gone. Each id is
 * the project's folder, which the launcher opens (`?open=`). A daemon that doesn't serve the route yet reads as none.
 */
export async function loadRecent(current: { name: string | null; root?: string | null }, f: Fetch = (...a) => fetch(...a)): Promise<RecentProject[]> {
  type Listed = { path?: unknown; name?: unknown; framework?: unknown; missing?: unknown };
  const r = await call<{ projects?: Listed[] }>(f, HOME_RECENTS_PATH).catch(() => ({ projects: [] as Listed[] }));
  const out: RecentProject[] = [];
  for (const p of Array.isArray(r.projects) ? r.projects : []) {
    if (typeof p.path !== "string" || !p.path || typeof p.name !== "string" || !p.name || p.missing === true) continue;
    // The open project: by its folder when the daemon says it, else by its name (shown capitalised: "Ledgerly").
    if (current.root ? p.path === current.root : p.name.toLowerCase() === current.name?.toLowerCase()) continue;
    const kind = typeof p.framework === "string" ? (FRAMEWORK[p.framework] ?? p.framework) : undefined;
    out.push(kind ? { id: p.path, name: p.name, kind } : { id: p.path, name: p.name });
  }
  return out;
}

export function homeCommands(f: Fetch = (...a) => fetch(...a)): EditorCommands {
  return {
    addContext: async (_project, input: ContextInput) => {
      const r = await call<{ count: number; entry?: AddedContext }>(f, "/api/context", { method: "POST", body: JSON.stringify(input) });
      window.dispatchEvent(new Event("inspa:context-changed"));
      return r;
    },
  };
}
