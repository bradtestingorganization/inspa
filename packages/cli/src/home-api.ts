/**
 * The projects the editor can switch to, and context (#595; protocol `commands/home.ts`):
 *
 *   GET    /api/home/recents                         → { projects: [{ path, name, framework, lastOpened, missing }] } (#1296)
 *   GET    /api/context[?draft=]                     → { entries, count } (a transcript's or doc's entry has an `excerpt`, #1242)
 *   POST   /api/context { kind, name, url | content | contentBase64, draft? } → { ok, entry, count }
 *   DELETE /api/context?name=[&draft=]               → { ok, count }
 *
 * `/api/home/recents` is Home's list of projects (`launcher/recents.ts`, `<configDir>/recents.json`), newest first,
 * read-only. It sends every entry, missing folders and the open project too; the editor leaves those out of Switch to.
 *
 * `draft` names a draft (`drafts-home.ts`); any other name is refused, so a path can't escape. Bodies are validated with
 * the protocol's zod schemas. Refusals are plain sentences: 400 `invalid-request`, 404 `not-found`, 413 `too-large`,
 * 422 `secret`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { addContextCommand, listContextCommand, listHomeRecentsCommand, removeContextCommand } from "@inspa/protocol";
import { allowHostsFromEnv } from "./link-fetch.js";
import {
  ContextError,
  MAX_CONTEXT_FILE_BYTES,
  addContextIn,
  addLinkContextIn,
  draftContextDir,
  listContextForHome,
  listContextIn,
  projectContextDir,
  removeContextIn,
} from "./context-store.js";
import { isDraft } from "./drafts-home.js";
import { MAX_BODY, readBody, sendJson } from "./edit-routes/shared.js";
import { projectsRoot } from "./launcher/clone.js";
import { listRecents, recentsPath } from "./launcher/recents.js";
import { projectName } from "./routes/meta.js";

export const CONTEXT_API_PATH = "/api/context";
export const HOME_RECENTS_PATH = "/api/home/recents";

export interface HomeApiOptions {
  /** The open project's root. */
  root: string;
  /** The folder that holds the drafts; default the projects folder (`projectsRoot()`, `INSPA_PROJECTS_DIR`). */
  draftsRoot?: string;
  /** The launcher's recent projects file; default `<configDir>/recents.json` (`recentsPath()`). */
  recentsFile?: string;
}

/** The refusal of a `draft` that is not in the drafts. */
export const UNKNOWN_DRAFT_REFUSAL = "There is no draft with that name on this computer.";

/** Room for the largest upload as base64, plus the rest of the body. */
const MAX_CONTEXT_BODY = Math.ceil((MAX_CONTEXT_FILE_BYTES * 4) / 3) + MAX_BODY;

const STATUS: Record<string, number> = {
  invalid: 400,
  "not-found": 404,
  "too-large": 413,
  secret: 422,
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
  return isDraft(draft, root) ? draftContextDir(root, draft) : undefined;
}

export async function handleHomeApi(req: IncomingMessage, res: ServerResponse, opts: HomeApiOptions): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://local");
  const method = req.method ?? "GET";
  if (url.pathname === CONTEXT_API_PATH) return context(req, res, url, method, opts);
  if (url.pathname === HOME_RECENTS_PATH) return homeRecents(res, method, opts);
  return false;
}

/** The launcher's recent projects, as its Recent projects list shows them: only the fields Switch to needs. */
function homeRecents(res: ServerResponse, method: string, opts: HomeApiOptions): true {
  if (method !== "GET" && method !== "HEAD") return refuse(res, 405, "method-not-allowed", "Recent projects are only read here; opening a project records it.");
  const projects = listRecents(opts.recentsFile ?? recentsPath()).map(({ path, name, framework, lastOpened, missing }) => ({
    path,
    // The name its own canvas shows.
    name: projectName(path) ?? name,
    framework,
    lastOpened,
    missing,
  }));
  sendJson(res, 200, listHomeRecentsCommand.response.parse({ projects }));
  return true;
}

async function context(req: IncomingMessage, res: ServerResponse, url: URL, method: string, opts: HomeApiOptions): Promise<boolean> {
  const draftParam = url.searchParams.get("draft") ?? undefined;
  try {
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
    if (e instanceof ContextError) return refuse(res, STATUS[e.code] ?? 400, e.code, e.message);
    if (e instanceof Error && e.message === "Request body is too large") return refuse(res, 413, "too-large", "That is too big to add as context.");
    throw e;
  }
}
