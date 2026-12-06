/**
 * Home's commands for the new editor (#586, master doc › C02 Home) over #595's routes: `/api/home/folders` (folders
 * on this computer) and `/api/context` (the open project's inspa/context/). The daemon doesn't register them yet
 * (#314): until it does a 404 reads as "no folders yet" and "Context · 0", and creating a folder or adding context
 * says the route's own refusal.
 *
 * What Home lists comes from the session: the open project with its design (the session), and the recent projects.
 * Every design and draft across projects arrives with the engine's listing (#314).
 */
import type { ContextInput, EditorCommands, HomeFolderListing, HomeInfo, HomeItem, SessionStore } from "@inspa/editor";

type Fetch = typeof fetch;

const EMPTY: HomeFolderListing = { folders: [], items: {} };

async function call<T>(f: Fetch, path: string, init?: RequestInit): Promise<T> {
  const res = await f(path, init ? { ...init, headers: { "content-type": "application/json" } } : undefined);
  const body = (await res.json().catch(() => ({}))) as T & { reason?: string; error?: string };
  if (!res.ok) throw new Error(body.reason ?? body.error ?? `Home couldn't reach ${path} (${res.status})`);
  return body;
}

/** The folder listing from a route reply (which also carries `ok` and `unfiled`). */
function listing(r: HomeFolderListing): HomeFolderListing {
  return { folders: r.folders ?? [], items: r.items ?? {} };
}

export function homeCommands(store: SessionStore, f: Fetch = (...a) => fetch(...a)): EditorCommands {
  const folders = () => call<HomeFolderListing>(f, "/api/home/folders").then(listing, () => EMPTY);
  const context = () =>
    call<{ count: number }>(f, "/api/context").then(
      (r) => r.count ?? 0,
      () => 0,
    );
  return {
    loadHome: async (): Promise<HomeInfo> => {
      const s = store.getState();
      const [list, count] = await Promise.all([folders(), context()]);
      const open = s.project
        ? [
            {
              id: s.project,
              name: s.project,
              detail: [s.app.url?.replace(/^https?:\/\//, ""), s.facts.framework].filter(Boolean).join(" · ") || undefined,
              context: count,
              // The design open now: the session, or the project's own canvas before one starts.
              designs: [{ id: s.session ?? "canvas", name: s.session ?? `${s.project} canvas`, lastOpened: new Date().toISOString() }],
            },
          ]
        : [];
      const others = s.recent.filter((r) => r.name !== s.project).map((r) => ({ id: r.id, name: r.name, context: 0, designs: [] }));
      return { ...list, projects: [...open, ...others], drafts: [] };
    },
    createFolder: async (name) => {
      await call(f, "/api/home/folders", { method: "POST", body: JSON.stringify({ name }) });
      return folders();
    },
    renameFolder: async (id, name) => listing(await call(f, "/api/home/folders", { method: "PATCH", body: JSON.stringify({ id, name }) })),
    deleteFolder: async (id) => listing(await call(f, `/api/home/folders?id=${encodeURIComponent(id)}`, { method: "DELETE" })),
    fileItem: async (item: HomeItem, folder) => listing(await call(f, "/api/home/folders", { method: "PATCH", body: JSON.stringify({ item, folder }) })),
    // The route takes the open project's context; another project's needs a project field on it (#314).
    addContext: async (_project, input: ContextInput) => {
      const r = await call<{ count: number }>(f, "/api/context", { method: "POST", body: JSON.stringify(input) });
      window.dispatchEvent(new Event("inspa:context-changed"));
      return r;
    },
  };
}
