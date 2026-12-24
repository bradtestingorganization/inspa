/**
 * MCP "read selection" (#591): the Inspa UI shares the element the designer selected so a
 * coding agent (Claude Code, Cursor) knows exactly which JSX element "this" is.
 *
 *   PUT /api/selection { src, component?, usage?, also?: string[], page? }  →  { ok: true, selection }
 *   … a plain location on a project whose locations need their token →  409 { reason: "stale-source", why: "no-token" }
 *   PUT /api/selection null                                                  →  { ok: true, selection: null }
 *   GET /api/selection                                                       →  { selection } (null when none)
 *
 * A location of the selection may come as the page's selection token (`src/A.tsx:42:5#rev.mark`):
 * it is taken out, the selection keeps the plain location. A selection is only answered while each
 * of its locations still names the selected element in its file (#1586, selection-proof.ts): then
 * `selection.tokens` maps each location to its token for the file as it is, which a reader resolves
 * the source with (`buildContext`). Once one does not, GET answers `{ selection: null, stale:
 * { reason: "stale-source", why, at, file?, error } }` (the edit routes' refusal, #1422): the preview
 * is behind the file, and the designer reloads it and selects the element again.
 *
 * In memory only; the server binds 127.0.0.1 and guard.ts already gates the PUT (same-origin
 * or token). Bad bodies answer 400 `{ ok: false, error }`.
 *
 * Discovery: `inspa` writes `.inspa/server.json` `{ url, pid, token }` on start and removes it on
 * exit, so the MCP `get_selection` tool can find the running server for this project. `token` is
 * the per-run `X-Inspa-Token` (guard.ts) so MCP tools that POST (`record_step`, #990) pass the
 * guard; the file is owner-only (0600) in the self-gitignored scratch dir, never served.
 *
 * Kept out of server.ts: it registers the handler with one line.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { chmod, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { ensureScratchDir, onSourceCommit, SCRATCH_DIR, splitSelectionToken, STALE_SOURCE_ERROR, type StaleWhy } from "@inspa/core";
import { putSelectionCommand } from "@inspa/protocol";
import { BadJsonError, BodyTooLargeError, readJsonBody, sendJson } from "./http.js";
import { carryOver, holdLocation, proveHeld, type FileReads, type HeldLocation } from "./selection-proof.js";

const MAX_BODY = 64 * 1024;
const MAX_ALSO = 50;
const SRC_RE = /^.+:\d+(?::\d+)?$/;

/** What GET answers about a selection whose location could not be found where it was selected. */
export const SELECTION_NOT_FOUND = "The selected element's location can't be found in the project as it is now. Select the element again in Inspa.";

/** The element the designer has selected in the Inspa UI. */
export interface SharedSelection {
  /** `data-inspa-src`: `file:line[:column]`. */
  src: string;
  /** `data-inspa-component`, if known. */
  component?: string;
  /** `data-inspa-usage` (call site of a composite), if any. */
  usage?: string;
  /** The other `src`s of a multi-selection (oldest first), empty for a single one. */
  also: string[];
  /** The app page the element is on. */
  page?: string;
  /** ISO time the UI shared it. */
  updatedAt: string;
}

const REV_RE = /^[0-9a-f]{16}$/;

/** The page's `revs` (file → `hashSource` of the text its stamps are true of), or empty. Throws SelectionBodyError. */
function parseRevs(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new SelectionBodyError(`"revs" must be an object of file → hash.`);
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_ALSO * 2 + 2 || entries.some(([file, rev]) => file.length > 2048 || typeof rev !== "string" || !REV_RE.test(rev))) {
    throw new SelectionBodyError(`"revs" must be an object of file → hash.`);
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

export class SelectionBodyError extends Error {}

function optString(raw: Record<string, unknown>, key: string): string | undefined {
  const v = raw[key];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new SelectionBodyError(`"${key}" must be a string.`);
  if (v.length > 2048) throw new SelectionBodyError(`"${key}" is too long.`);
  return v;
}

/** Validate a PUT body: null clears, otherwise a selection. Throws SelectionBodyError. */
export function parseSelectionBody(raw: unknown, now: () => Date = () => new Date()): SharedSelection | null {
  return parseSharedSelection(raw, now).selection;
}

/** A location of the body without its selection token (which goes into `tokens`). */
function plain(value: unknown, tokens: Map<string, string>): unknown {
  if (typeof value !== "string") return value;
  const token = splitSelectionToken(value.trim());
  if (!token) return value;
  tokens.set(token.location, value.trim());
  return token.location;
}

/**
 * `parseSelectionBody`, and the proof the page gave with it: the selection tokens its locations came
 * with (plain location → token) and `revs` (file → the text the page's stamps are true of).
 */
export function parseSharedSelection(
  raw: unknown,
  now: () => Date = () => new Date(),
): { selection: SharedSelection | null; tokens: Map<string, string>; revs: Record<string, string> } {
  const tokens = new Map<string, string>();
  let revs: Record<string, string> = {};
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    const body = { ...(raw as Record<string, unknown>) };
    revs = parseRevs(body.revs);
    body.src = plain(body.src, tokens);
    body.usage = plain(body.usage, tokens);
    if (Array.isArray(body.also)) body.also = body.also.map((s) => plain(s, tokens));
    raw = body;
  }
  return { selection: parseSelection(raw, now), tokens, revs };
}

/**
 * The route's 400 for a body its parser refuses (a {@link SelectionBodyError}), else undefined: the route answers
 * that body itself.
 */
function selectionRefusal(body: unknown): { status: 400; body: { ok: false; error: string } } | undefined {
  try {
    parseSharedSelection(body);
    return undefined;
  } catch (e) {
    if (e instanceof SelectionBodyError) return { status: 400, body: { ok: false, error: e.message } };
    return undefined;
  }
}

/**
 * Sharing a selection refuses in the route's own words, for the router's command check (command-check.ts
 * `ROUTE_REFUSALS`, #12): a body the schema refuses gets this route's 400 `{ ok: false, error }`, the same sentence the
 * route gives it. The schema's `revs` is a record keyed by the file names sent, and the check's own words would name
 * the refused key (#1572); the route's sentences never quote the body. A body the schema refuses but the route takes
 * (a call site whose selection token puts it just over 2,048 characters) is left to the route, as before.
 */
export const SELECTION_REFUSALS: ReadonlyMap<string, (body: unknown) => { status: 400; body: unknown } | undefined> = new Map([
  [putSelectionCommand.name, selectionRefusal],
]);

function parseSelection(raw: unknown, now: () => Date): SharedSelection | null {
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new SelectionBodyError("Body must be a selection object or null.");
  const body = raw as Record<string, unknown>;
  if (typeof body.src !== "string" || !SRC_RE.test(body.src.trim())) {
    throw new SelectionBodyError(`"src" must be a data-inspa-src value like "src/App.tsx:12:5".`);
  }
  let also: string[] = [];
  if (body.also !== undefined && body.also !== null) {
    if (!Array.isArray(body.also) || body.also.some((s) => typeof s !== "string" || !SRC_RE.test(s.trim()))) {
      throw new SelectionBodyError(`"also" must be a list of data-inspa-src values.`);
    }
    also = (body.also as string[]).slice(0, MAX_ALSO).map((s) => s.trim());
  }
  const out: SharedSelection = { src: body.src.trim(), also, updatedAt: now().toISOString() };
  const component = optString(body, "component");
  const usage = optString(body, "usage");
  const page = optString(body, "page");
  if (component) out.component = component;
  if (usage) out.usage = usage;
  if (page) out.page = page;
  return out;
}

export interface SelectionApi {
  /** Handles `/api/selection`; returns true when it took the request. */
  (req: IncomingMessage, res: ServerResponse, path: string): boolean;
  current(): SharedSelection | null;
}

export interface SelectionApiOptions {
  /** Called when the designer selects something (not when the selection is cleared). Must not throw. */
  onSelect?: (selection: SharedSelection) => void;
  /**
   * The project root: with it, each location is bound to its file when it is shared and GET answers
   * a selection only while every one of them holds (selection-proof.ts). Without it (a server with no
   * project), the selection is answered as it was shared.
   */
  root?: string;
}

/** What GET says of a selection one of whose locations no longer holds. */
export interface StaleSelection {
  reason: "stale-source";
  why: StaleWhy;
  /** The location that no longer names the selected element. */
  at: string;
  file?: string;
  error: string;
}

export function createSelectionApi(opts: SelectionApiOptions = {}): SelectionApi {
  let selection: SharedSelection | null = null;
  let held: HeldLocation[] = [];
  let stopCarrying: (() => void) | undefined;
  const hold = (next: SharedSelection | null, tokens: Map<string, string>, revs: Record<string, string>): void => {
    stopCarrying?.();
    stopCarrying = undefined;
    held = [];
    const root = opts.root;
    if (!next || !root) return;
    const locations = [...new Set([next.src, ...(next.usage ? [next.usage] : []), ...next.also])];
    held = locations.map((location) => holdLocation(root, tokens.get(location) ?? location, revs));
    const current = held;
    stopCarrying = onSourceCommit((commit) => {
      for (const location of current) carryOver(location, commit);
    });
  };
  /** The GET answer: the selection with each location's token for its file as it is, or why not. */
  const answer = (): { selection: (SharedSelection & { tokens?: Record<string, string> }) | null; stale?: StaleSelection } => {
    if (!selection || !opts.root) return { selection };
    const tokens: Record<string, string> = {};
    const reads: FileReads = new Map();
    for (const location of held) {
      const proof = proveHeld(location, reads);
      if ("why" in proof) {
        const behind = proof.why === "rev" || proof.why === "mark" || proof.why === "changed";
        const stale: StaleSelection = {
          reason: "stale-source",
          why: proof.why,
          at: location.location,
          ...(location.file ? { file: location.file } : {}),
          error: behind ? STALE_SOURCE_ERROR : SELECTION_NOT_FOUND,
        };
        return { selection: null, stale };
      }
      if (proof.token) tokens[location.location] = proof.token;
    }
    return { selection: { ...selection, ...(Object.keys(tokens).length ? { tokens } : {}) } };
  };
  const handle = ((req: IncomingMessage, res: ServerResponse, p: string): boolean => {
    if (p !== "/api/selection") return false;
    if (req.method === "GET" || req.method === "HEAD") {
      sendJson(res, 200, answer());
      return true;
    }
    if (req.method === "PUT" || req.method === "POST") {
      void readJsonBody(req, { maxBytes: MAX_BODY })
        .then((parsed) => {
          const shared = parseSharedSelection(parsed);
          selection = shared.selection;
          hold(selection, shared.tokens, shared.revs);
          // The edit routes' refusal (#1422): the UI has the page prove the location and shares it again with its token.
          const plain = held.find((h) => h.why === "no-token");
          if (plain) sendJson(res, 409, { ok: false, error: SELECTION_NOT_FOUND, reason: "stale-source", why: "no-token", at: plain.location });
          else sendJson(res, 200, { ok: true, selection });
          if (selection) opts.onSelect?.(selection);
        })
        .catch((e: Error) => {
          const status = e instanceof BodyTooLargeError ? 413 : e instanceof SelectionBodyError || e instanceof BadJsonError ? 400 : 500;
          sendJson(res, status, { ok: false, error: e instanceof BadJsonError ? "Body is not valid JSON." : e.message });
        });
      return true;
    }
    sendJson(res, 405, { error: "method not allowed" });
    return true;
  }) as SelectionApi;
  handle.current = () => selection;
  return handle;
}

// --- .inspa/server.json: how the MCP server finds the running Inspa for this project ---

export const SERVER_INFO_FILE = "server.json";

export interface ServerInfo {
  /** Inspa's own window and API. */
  url: string;
  /** Where the designer's app is served, for tools that open its pages: `url` shows Inspa around it. */
  appUrl?: string;
  pid: number;
  /** The server's `X-Inspa-Token` (#990), for MCP tools that POST. */
  token?: string;
}

export const serverInfoPath = (root: string) => path.join(path.resolve(root), SCRATCH_DIR, SERVER_INFO_FILE);

/** Write `.inspa/server.json` (the scratch dir is self-gitignored). Returns a remover. */
export async function writeServerInfo(root: string, info: ServerInfo): Promise<() => void> {
  await ensureScratchDir(root);
  const file = serverInfoPath(root);
  await writeFile(file, JSON.stringify(info, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(file, 0o600).catch(() => undefined); // an older file keeps its mode on overwrite
  return () => removeServerInfo(root, info.pid);
}

/** Remove `.inspa/server.json` if it still belongs to `pid` (another start may have replaced it). */
export function removeServerInfo(root: string, pid: number = process.pid): void {
  const current = readServerInfo(root);
  if (current && current.pid !== pid) return;
  try {
    rmSync(serverInfoPath(root), { force: true });
  } catch {
    /* best effort */
  }
}

/** The running server for this project, or null when there is none (or the file is unreadable). */
export function readServerInfo(root: string): ServerInfo | null {
  const file = serverInfoPath(root);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<ServerInfo>;
    if (typeof raw.url !== "string" || !raw.url) return null;
    return {
      url: raw.url,
      ...(typeof raw.appUrl === "string" && raw.appUrl ? { appUrl: raw.appUrl } : {}),
      pid: typeof raw.pid === "number" ? raw.pid : 0,
      ...(typeof raw.token === "string" && raw.token ? { token: raw.token } : {}),
    };
  } catch {
    return null;
  }
}
