/**
 * Home's commands for the new editor (#586, master doc › C02 Home) over #595's routes: `/api/home/folders` (folders
 * on this computer) and `/api/context` (the open project's inspa/context/). The daemon doesn't register them yet
 * (#314): until it does a 404 reads as "no folders yet" and "Context · 0", and creating a folder or adding context
 * says the route's own refusal.
 *
 * What Home lists comes from the session: the open project with its design (the session), and the recent projects.
 * Drafts come from `/api/home/drafts` (#1182): every no-repo folder under the projects folder, keyed by its folder
 * (HomeDraft.project), so opening one opens that folder. Every design across projects arrives with engine's (#314).
 */
import type {
  AddedContext,
  ContextInput,
  EditorCommands,
  HomeDraft,
  HomeFolderListing,
  HomeInfo,
  HomeItem,
  HomeProject,
  RecentProject,
  SessionStore,
  ThrownAwayDraft,
} from "@inspa/editor";

type ContextEntries = NonNullable<HomeProject["contextEntries"]>;

type Fetch = typeof fetch;

const EMPTY: HomeFolderListing = { folders: [], items: {} };

async function call<T>(f: Fetch, path: string, init?: RequestInit): Promise<T> {
  const res = await f(path, init ? { ...init, headers: { "content-type": "application/json" } } : undefined);
  const body = (await res.json().catch(() => ({}))) as T & {
    reason?: string;
    error?: string;
  };
  if (!res.ok) throw new Error(body.reason ?? body.error ?? `Home couldn't reach ${path} (${res.status})`);
  return body;
}

/** The folder listing from a route reply (which also carries `ok` and `unfiled`). */
function listing(r: HomeFolderListing): HomeFolderListing {
  return { folders: r.folders ?? [], items: r.items ?? {} };
}

/** Where the project daemon lists the launcher's recent projects (asked of engine on #1087; until then a 404). */
export const HOME_RECENTS_PATH = "/api/home/recents";

const FRAMEWORK: Record<string, string> = { vite: "Vite", next: "Next.js", static: "HTML/CSS" };

/**
 * The projects the project popover and Home can switch to: the launcher's recent projects (its `recents.json`, filled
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

export function homeCommands(store: SessionStore, f: Fetch = (...a) => fetch(...a)): EditorCommands {
  const folders = () => call<HomeFolderListing>(f, "/api/home/folders").then(listing, () => EMPTY);
  // The open project's context: its count and its entries (with excerpts, #1242) for search.
  const context = () =>
    call<{ count: number; entries?: ContextEntries }>(f, "/api/context").then(
      (r) => ({ count: r.count ?? 0, entries: r.entries ?? [] }),
      () => ({ count: 0, entries: [] as ContextEntries }),
    );
  type WireDraft = {
    id: string;
    name: string;
    path: string;
    lastOpened: string;
    frames: number;
    context: number;
    contextEntries?: ContextEntries;
  };
  const toDraft = (d: WireDraft): HomeDraft => ({
    project: d.path,
    id: d.id,
    name: d.name,
    detail: `${d.frames} ${d.frames === 1 ? "frame" : "frames"} · Context · ${d.context}`,
    lastOpened: d.lastOpened,
    context: d.context,
    contextEntries: d.contextEntries ?? [],
  });
  // A missing route (an older daemon) reads as no drafts.
  const drafts = () =>
    call<{
      drafts?: WireDraft[];
      thrownAway?: Array<WireDraft & { thrownAwayAt: string; expiresAt: string }>;
    }>(f, "/api/home/drafts").then(
      (r): { live: HomeDraft[]; thrownAway: ThrownAwayDraft[] } => ({
        live: (r.drafts ?? []).map(toDraft),
        thrownAway: (r.thrownAway ?? []).map((d) => ({
          ...toDraft(d),
          thrownAwayAt: d.thrownAwayAt,
          expiresAt: d.expiresAt,
        })),
      }),
      () => ({ live: [], thrownAway: [] }),
    );
  const draftCall = async (method: string, body?: unknown, query = ""): Promise<void> => {
    await call(f, `/api/home/drafts${query}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };
  return {
    loadHome: async (): Promise<HomeInfo> => {
      const s = store.getState();
      const [list, ctx, draftList] = await Promise.all([folders(), context(), drafts()]);
      const open = s.project
        ? [
            {
              id: s.project,
              name: s.project,
              detail: [s.app.url?.replace(/^https?:\/\//, ""), s.facts.framework].filter(Boolean).join(" · ") || undefined,
              context: ctx.count,
              contextEntries: ctx.entries,
              canAddContext: true,
              // The design open now: the session, or the project's own canvas before one starts.
              designs: [
                {
                  id: s.session ?? "canvas",
                  name: s.session ?? `${s.project} canvas`,
                  lastOpened: new Date().toISOString(),
                },
              ],
            },
          ]
        : [];
      const others = s.recent.filter((r) => r.name !== s.project).map((r) => ({ id: r.id, name: r.name, context: 0, designs: [] }));
      return {
        ...list,
        projects: [...open, ...others],
        drafts: draftList.live,
        thrownAway: draftList.thrownAway,
      };
    },
    createFolder: async (name) => {
      await call(f, "/api/home/folders", {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      return folders();
    },
    renameFolder: async (id, name) =>
      listing(
        await call(f, "/api/home/folders", {
          method: "PATCH",
          body: JSON.stringify({ id, name }),
        }),
      ),
    deleteFolder: async (id) =>
      listing(
        await call(f, `/api/home/folders?id=${encodeURIComponent(id)}`, {
          method: "DELETE",
        }),
      ),
    renameDraft: (id, name) => draftCall("PATCH", { id, name }),
    duplicateDraft: (id) => draftCall("POST", { id }),
    throwAwayDraft: (id) => draftCall("DELETE", undefined, `?id=${encodeURIComponent(id)}`),
    restoreDraft: (id) => draftCall("PATCH", { id, restore: true }),
    fileItem: async (item: HomeItem, folder) =>
      listing(
        await call(f, "/api/home/folders", {
          method: "PATCH",
          body: JSON.stringify({ item, folder }),
        }),
      ),
    // The route takes the open project's context, or a draft's own with `input.draft` (#1182). Home only offers those
    // (`canAddContext`); another project's needs a project field on the route (#314).
    addContext: async (_project, input: ContextInput) => {
      const r = await call<{ count: number; entry?: AddedContext }>(f, "/api/context", { method: "POST", body: JSON.stringify(input) });
      window.dispatchEvent(new Event("inspa:context-changed"));
      return r;
    },
  };
}
