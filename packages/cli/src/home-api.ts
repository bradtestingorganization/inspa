/**
 * Home folders and context routes (#595; protocol `commands/home.ts`):
 *
 *   GET    /api/home/folders                         → { folders: [{ id, name, createdAt, count }], items, unfiled }
 *   POST   /api/home/folders { name }                → { ok, folder }
 *   PATCH  /api/home/folders { id, name }            → rename        → { ok, ...listing }
 *   PATCH  /api/home/folders { item, folder | null } → file an item  → { ok, ...listing }
 *   DELETE /api/home/folders?id=                     → { ok, ...listing } (its items go back to Unfiled)
 *   GET    /api/home/drafts                          → { drafts: [{ id, name, path, lastOpened, frames, context, contextEntries }], thrownAway } (#1182, #1242)
 *   PATCH  /api/home/drafts { id, name }             → rename                        → { ok, ...drafts listing } (#1258)
 *   PATCH  /api/home/drafts { id, restore: true }    → back from Recently thrown away → { ok, ...drafts listing }
 *   POST   /api/home/drafts { id }                   → duplicate, filed in the same Home folder → { ok, draft, ...listing }
 *   DELETE /api/home/drafts?id=                      → throw away for 30 days        → { ok, ...drafts listing }
 *   GET    /api/home/recents                         → { projects: [{ path, name, framework, lastOpened, missing }] } (#1296)
 *   GET    /api/context[?draft=]                     → { entries, count } (a transcript's or doc's entry has an `excerpt`, #1242)
 *   POST   /api/context { kind, name, url | content | contentBase64, draft? } → { ok, entry, count }
 *   DELETE /api/context?name=[&draft=]               → { ok, count }
 *
 * `/api/home/recents` is the launcher's Recent projects (`launcher/recents.ts`, `<configDir>/recents.json`), newest
 * first, read-only: the launcher records every open (`POST /api/launcher/recents`), so this route never writes. It sends
 * every entry, missing folders and the open project too; the editor leaves those out of Switch to.
 *
 * `draft` is a draft id from the drafts listing (`drafts-home.ts`); any other is refused, so a path can't escape.
 *
 * {@link handleHomeApi} answers true when it handled the request. Registering it in the project server is one line in
 * engine's route table (asked for on #314). Bodies are validated with the protocol's zod schemas. Refusals are plain
 * sentences: 400 `invalid-request`, 404 `not-found`, 413 `too-large`, 422 `secret` / `context-on-folder`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  addContextCommand,
  createHomeFolderCommand,
  deleteHomeFolderCommand,
  listContextCommand,
  duplicateHomeDraftCommand,
  listHomeDraftsCommand,
  listHomeRecentsCommand,
  removeContextCommand,
  throwAwayHomeDraftCommand,
  updateHomeDraftCommand,
  updateHomeFolderCommand,
} from "@inspa/protocol";
import { allowHostsFromEnv } from "./link-fetch.js";
import {
  ContextError,
  MAX_CONTEXT_FILE_BYTES,
  MAX_HOME_CONTEXT,
  addContextIn,
  addLinkContextIn,
  draftContextDir,
  listContextForHome,
  listContextIn,
  projectContextDir,
  removeContextIn,
} from "./context-store.js";
import { type DraftListing, DraftHomeError, duplicateDraft, findDraft, listHomeDrafts, renameDraft, restoreDraft, throwAwayDraft } from "./drafts-home.js";
import { MAX_BODY, readBody, sendJson } from "./edit-routes/shared.js";
import { projectsRoot } from "./launcher/clone.js";
import { HomeFolderError, attachContextToFolder, createFolder, deleteFolder, fileItem, homeFoldersPath, listFolders, renameFolder } from "./home-folders.js";

export const HOME_FOLDERS_PATH = "/api/home/folders";
export const CONTEXT_API_PATH = "/api/context";
export const HOME_DRAFTS_PATH = "/api/home/drafts";
export const HOME_RECENTS_PATH = "/api/home/recents";

export interface HomeApiOptions {
  /** The open project's root. */
  root: string;
  /** The folders file; default `<configDir>/home-folders.json`. */
  foldersFile?: string;
  /** The folder that holds the drafts; default the projects folder (`projectsRoot()`, `INSPA_PROJECTS_DIR`). */
  draftsRoot?: string;
  /** The launcher's recent projects file; default `<configDir>/recents.json` (`recentsPath()`). */
  recentsFile?: string;
}

/** The refusal of a `draft` that is not in the drafts listing. */
export const UNKNOWN_DRAFT_REFUSAL = "There is no draft with that name on this computer.";

/** Room for the largest upload as base64, plus the rest of the body. */
const MAX_CONTEXT_BODY = Math.ceil((MAX_CONTEXT_FILE_BYTES * 4) / 3) + MAX_BODY;

/** The route's refusal of a body that is no folder to make (also the router's, through {@link HOME_FOLDER_REFUSALS}). */
export const FOLDER_NAME_REFUSAL = "A folder needs a name of at most 80 characters.";
/** The route's refusal of a body that is neither a rename nor an item to file. */
export const FOLDER_UPDATE_REFUSAL = "Rename a folder with an id and a name, or file a design or draft with an item and a folder.";

/** A body that tries to give a folder context: the route refuses it as `context-on-folder` before it checks the rest. */
const givesFolderContext = (body: unknown): boolean => !!body && typeof body === "object" && "context" in body;

/**
 * The folder writes' refusals in the route's own words, for the router's command check (command-check.ts
 * `ROUTE_REFUSALS`, #12): a body the schema refuses gets the same `400 { ok: false, error: "invalid-request", reason }`
 * this route gives, and a body with `context` is left to the route, whose 422 `context-on-folder` comes first.
 */
export const HOME_FOLDER_REFUSALS: ReadonlyMap<string, (body: unknown) => { status: 400; body: unknown } | undefined> = new Map(
  (
    [
      [createHomeFolderCommand.name, FOLDER_NAME_REFUSAL],
      [updateHomeFolderCommand.name, FOLDER_UPDATE_REFUSAL],
    ] as const
  ).map(([name, reason]) => [
    name,
    (body: unknown) =>
      givesFolderContext(body)
        ? undefined
        : {
            status: 400 as const,
            body: { ok: false, error: "invalid-request", reason },
          },
  ]),
);

const STATUS: Record<string, number> = {
  invalid: 400,
  "not-found": 404,
  "too-large": 413,
  secret: 422,
  "context-on-folder": 422,
};

function refuse(res: ServerResponse, status: number, error: string, reason: string): true {
  sendJson(res, status, { ok: false, error, reason });
  return true;
}

async function jsonBody(req: IncomingMessage, max = MAX_BODY): Promise<unknown> {
  const raw = await readBody(req, max);
  try {
    return raw ? (JSON.parse(raw) as unknown) : {};
  } catch {
    return undefined;
  }
}

/** The context folder: the open project's, or a listed draft's own (undefined for a draft that isn't listed). */
function contextDir(opts: HomeApiOptions, draft: string | undefined): string | undefined {
  if (draft === undefined) return projectContextDir(opts.root);
  const root = opts.draftsRoot ?? projectsRoot();
  return findDraft(draft, root) ? draftContextDir(root, draft) : undefined;
}

export async function handleHomeApi(req: IncomingMessage, res: ServerResponse, opts: HomeApiOptions): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://local");
  const method = req.method ?? "GET";
  if (url.pathname === HOME_FOLDERS_PATH) return homeFolders(req, res, url, method, opts);
  if (url.pathname === CONTEXT_API_PATH) return context(req, res, url, method, opts);
  if (url.pathname === HOME_DRAFTS_PATH) return homeDrafts(req, res, url, method, opts);
  if (url.pathname === HOME_RECENTS_PATH) return await homeRecents(res, method, opts);
  return false;
}

/** The launcher's recent projects, as its Recent projects list shows them: only the fields Switch to needs. */
async function homeRecents(res: ServerResponse, method: string, opts: HomeApiOptions): Promise<true> {
  if (method !== "GET" && method !== "HEAD") return refuse(res, 405, "method-not-allowed", "Recent projects are only read here; opening a project records it.");
  // Loaded on first use: the launcher's store imports its session module, whose imports reach the router's command
  // check, which imports this file's refusals; a static import would make that a cycle at load time.
  const { listRecents, recentsPath } = await import("./launcher/recents.js");
  const projects = listRecents(opts.recentsFile ?? recentsPath()).map(({ path, name, framework, lastOpened, missing }) => ({
    path,
    name,
    framework,
    lastOpened,
    missing,
  }));
  sendJson(res, 200, listHomeRecentsCommand.response.parse({ projects }));
  return true;
}

/** The drafts listing, after removing drafts thrown away more than 30 days ago (and unfiling them from Home folders). */
function draftsListing(opts: HomeApiOptions) {
  const file = opts.foldersFile ?? homeFoldersPath();
  const unfile = (d: DraftListing) => {
    try {
      fileItem(file, { kind: "draft", project: d.path, draft: d.id }, null);
    } catch {
      // A folder file that can't be written only leaves a stale entry behind.
    }
  };
  const root = opts.draftsRoot ?? projectsRoot();
  const listing = listHomeDrafts(root, Date.now(), unfile);
  // Each draft carries its own context with excerpts (#1242), so Home's search finds it without a call per key.
  const drafts = listing.drafts.map((d) => ({ ...d, contextEntries: listContextForHome(draftContextDir(root, d.id)).slice(0, MAX_HOME_CONTEXT) }));
  return listHomeDraftsCommand.response.parse({ ...listing, drafts });
}

/** The Home folder that holds this draft, if any. */
function folderOfDraft(file: string, d: DraftListing): string | null {
  const { items } = listFolders(file);
  for (const [folder, list] of Object.entries(items)) if (list.some((i) => i.kind === "draft" && i.draft === d.id && i.project === d.path)) return folder;
  return null;
}

const DRAFT_UPDATE_REFUSAL = "Rename a draft with its id and a name of at most 80 characters, or restore one with its id.";

async function homeDrafts(req: IncomingMessage, res: ServerResponse, url: URL, method: string, opts: HomeApiOptions): Promise<boolean> {
  const root = opts.draftsRoot ?? projectsRoot();
  const file = opts.foldersFile ?? homeFoldersPath();
  try {
    if (method === "GET") {
      sendJson(res, 200, draftsListing(opts));
      return true;
    }
    if (method === "DELETE") {
      const q = throwAwayHomeDraftCommand.request.safeParse({
        id: url.searchParams.get("id") ?? undefined,
      });
      if (!q.success) return refuse(res, 400, "invalid-request", "Say which draft to throw away.");
      throwAwayDraft(root, q.data.id);
      sendJson(res, 200, { ok: true, ...draftsListing(opts) });
      return true;
    }
    if (method !== "POST" && method !== "PATCH") return refuse(res, 405, "method-not-allowed", "That isn't something Home's drafts can do.");
    const body = await jsonBody(req);
    if (method === "POST") {
      const b = duplicateHomeDraftCommand.request.safeParse(body);
      if (!b.success) return refuse(res, 400, "invalid-request", "Say which draft to duplicate.");
      const source = findDraft(b.data.id, root);
      const copy = duplicateDraft(root, b.data.id);
      const folder = source ? folderOfDraft(file, source) : null;
      if (folder) fileItem(file, { kind: "draft", project: copy.path, draft: copy.id }, folder);
      sendJson(res, 200, { ok: true, draft: copy, ...draftsListing(opts) });
      return true;
    }
    const b = updateHomeDraftCommand.request.safeParse(body);
    if (!b.success) return refuse(res, 400, "invalid-request", DRAFT_UPDATE_REFUSAL);
    if ("name" in b.data) renameDraft(root, b.data.id, b.data.name);
    else restoreDraft(root, b.data.id);
    sendJson(res, 200, { ok: true, ...draftsListing(opts) });
    return true;
  } catch (e) {
    if (e instanceof DraftHomeError || e instanceof HomeFolderError) return refuse(res, STATUS[e.code] ?? 400, e.code, e.message);
    throw e;
  }
}

async function homeFolders(req: IncomingMessage, res: ServerResponse, url: URL, method: string, opts: HomeApiOptions): Promise<boolean> {
  const file = opts.foldersFile ?? homeFoldersPath();
  try {
    if (method === "GET") {
      sendJson(res, 200, listFolders(file));
      return true;
    }
    if (method === "DELETE") {
      const q = deleteHomeFolderCommand.request.safeParse({
        id: url.searchParams.get("id") ?? undefined,
      });
      if (!q.success) return refuse(res, 400, "invalid-request", "Say which folder to delete.");
      deleteFolder(file, q.data.id);
      sendJson(res, 200, { ok: true, ...listFolders(file) });
      return true;
    }
    if (method !== "POST" && method !== "PATCH") return refuse(res, 405, "method-not-allowed", "That isn't something Home folders can do.");
    const body = await jsonBody(req);
    if (givesFolderContext(body)) attachContextToFolder();
    if (method === "POST") {
      const b = createHomeFolderCommand.request.safeParse(body);
      if (!b.success) return refuse(res, 400, "invalid-request", FOLDER_NAME_REFUSAL);
      const folder = createFolder(file, b.data.name);
      sendJson(res, 200, { ok: true, folder: { ...folder, count: 0 } });
      return true;
    }
    const b = updateHomeFolderCommand.request.safeParse(body);
    if (!b.success) return refuse(res, 400, "invalid-request", FOLDER_UPDATE_REFUSAL);
    if ("id" in b.data) renameFolder(file, b.data.id, b.data.name);
    else fileItem(file, b.data.item, b.data.folder);
    sendJson(res, 200, { ok: true, ...listFolders(file) });
    return true;
  } catch (e) {
    if (e instanceof HomeFolderError) return refuse(res, STATUS[e.code] ?? 400, e.code, e.message);
    throw e;
  }
}

async function context(req: IncomingMessage, res: ServerResponse, url: URL, method: string, opts: HomeApiOptions): Promise<boolean> {
  const draftParam = url.searchParams.get("draft") ?? undefined;
  try {
    if (url.searchParams.has("folder")) attachContextToFolder();
    if (method === "GET") {
      const q = listContextCommand.request.safeParse({ draft: draftParam });
      if (!q.success) return refuse(res, 400, "invalid-request", UNKNOWN_DRAFT_REFUSAL);
      const dir = contextDir(opts, q.data.draft);
      if (!dir) return refuse(res, 404, "not-found", UNKNOWN_DRAFT_REFUSAL);
      const entries = listContextForHome(dir);
      sendJson(res, 200, { entries, count: entries.length });
      return true;
    }
    if (method === "DELETE") {
      const q = removeContextCommand.request.safeParse({
        name: url.searchParams.get("name") ?? undefined,
        draft: draftParam,
      });
      if (!q.success) return refuse(res, 400, "invalid-request", "Say which context to remove.");
      const dir = contextDir(opts, q.data.draft);
      if (!dir) return refuse(res, 404, "not-found", UNKNOWN_DRAFT_REFUSAL);
      removeContextIn(dir, q.data.name);
      sendJson(res, 200, { ok: true, count: listContextIn(dir).length });
      return true;
    }
    if (method !== "POST") return refuse(res, 405, "method-not-allowed", "That isn't something context can do.");
    const body = await jsonBody(req, MAX_CONTEXT_BODY);
    if (body && typeof body === "object" && "folder" in body) attachContextToFolder();
    const b = addContextCommand.request.safeParse(body);
    if (!b.success) return refuse(res, 400, "invalid-request", "Context is a file, a link, a transcript or a doc, with a name.");
    const { kind, name, draft } = b.data;
    const dir = contextDir(opts, draft);
    if (!dir) return refuse(res, 404, "not-found", UNKNOWN_DRAFT_REFUSAL);
    let entry;
    if (kind === "link") {
      if (!b.data.url) return refuse(res, 400, "invalid-request", "A link needs its web address.");
      // Fetched once, here (#1216): a page that can't be read still keeps the link, with a plain note.
      entry = await addLinkContextIn(dir, { name, url: b.data.url }, { allowHosts: allowHostsFromEnv() });
    } else if (kind === "file") {
      if (b.data.contentBase64 === undefined) return refuse(res, 400, "invalid-request", "The file is missing.");
      entry = addContextIn(dir, {
        kind,
        name,
        content: new Uint8Array(Buffer.from(b.data.contentBase64, "base64")),
      });
    } else {
      if (b.data.content === undefined) return refuse(res, 400, "invalid-request", "The text is missing.");
      entry = addContextIn(dir, { kind, name, content: b.data.content });
    }
    sendJson(res, 200, { ok: true, entry, count: listContextIn(dir).length });
    return true;
  } catch (e) {
    if (e instanceof ContextError || e instanceof HomeFolderError) return refuse(res, STATUS[e.code] ?? 400, e.code, e.message);
    if (e instanceof Error && e.message === "Request body is too large") return refuse(res, 413, "too-large", "That is too big to add as context.");
    throw e;
  }
}
