/**
 * "Send to engineers" in the editor, for an HTML/CSS project (the HTML/CSS workflow docs page, ../static/handoff.ts).
 *
 * - `GET /api/static/handoff` → `{ static, engineersRepo?, mode?, pages }`: whether this project is HTML/CSS (the
 *   editor shows the button only then), the repository and mode saved from last time, and the pages.
 * - `POST /api/static/handoff { title, notes?, pageNotes?, to?, mode?, noSend? }` → `{ rel, commit?, pushed, url?,
 *   screenshotsSkipped? }`: builds and commits the package and tells the engineers with the designer's `gh`.
 *   400 with a sentence the designer can act on (no repository yet, not on GitHub, gh failed).
 */
import type { IncomingMessage } from "node:http";
import type { CommandRunner, Screenshotter } from "@inspa/core";
import { sendStaticHandoffCommand } from "@inspa/protocol";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { HandoffSendError, isRepoName, listPages, readHandoffConfig, sendToEngineers, type HandoffMode } from "../static/handoff.js";
import { isStaticProject } from "../static/project.js";
import { isRead, reply, type RouteFactory } from "./types.js";

export const STATIC_HANDOFF_PATH = "/api/static/handoff";

/** The most the route reads (also the router's check, command-check.ts `CHECKED_BODY_LIMITS`). */
export const STATIC_HANDOFF_BODY_MAX = 200_000;
/** The route's refusal of a body that is not JSON (or JSON `null`). */
export const STATIC_HANDOFF_NOT_OBJECT = "Body must be a JSON object";
/** The route's refusal of a hand-off without a title. */
export const STATIC_HANDOFF_NO_TITLE = 'Give the hand-off a title, e.g. "New pricing page".';
/** The route's refusal of a `to` that is no `owner/name`. */
export const STATIC_HANDOFF_BAD_REPO = "Write the engineers' repository as owner/name.";

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * The route's 400 for a body it refuses before it builds anything, else undefined: JSON `null`, no title, then a `to`
 * that is no repository. A body that is not an object has no title. What it drops rather than refuses (a `mode` it
 * doesn't know, a `notes` or a page note that is not a string, a `noSend` that is not `true`) is not refused here.
 */
function refusal(body: unknown): { status: 400; body: { error: string } } | undefined {
  if (body === null) return { status: 400, body: { error: STATIC_HANDOFF_NOT_OBJECT } };
  const { title, to } = (typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (!text(title, 120)) return { status: 400, body: { error: STATIC_HANDOFF_NO_TITLE } };
  if (to !== undefined && to !== "" && !isRepoName(to)) return { status: 400, body: { error: STATIC_HANDOFF_BAD_REPO } };
  return undefined;
}

/**
 * Send to engineers refuses in the route's own words, for the router's command check (command-check.ts
 * `ROUTE_REFUSALS`, #12): a body the schema refuses for its title or `to` gets this route's 400 `{ error }`. One the
 * schema refuses for a field the route drops is left to the route, so a page note's path (a key of `pageNotes`) is
 * never quoted back (#1572).
 */
export const STATIC_HANDOFF_REFUSALS: ReadonlyMap<string, (body: unknown) => { status: 400; body: unknown } | undefined> = new Map([
  [sendStaticHandoffCommand.name, refusal],
]);

async function send(req: IncomingMessage, root: string, deps: StaticHandoffDeps): Promise<[number, unknown]> {
  let raw: unknown;
  try {
    raw = await readJsonBody(req, {
      maxBytes: STATIC_HANDOFF_BODY_MAX,
      empty: {},
    });
  } catch (e) {
    return [
      bodyErrorStatus(e),
      {
        error: e instanceof BodyTooLargeError ? "Request body too large" : STATIC_HANDOFF_NOT_OBJECT,
      },
    ];
  }
  const refused = refusal(raw);
  if (refused) return [refused.status, refused.body];
  const body = raw as Record<string, unknown>;
  const title = text(body.title, 120);
  const mode: HandoffMode | undefined = body.mode === "issue" || body.mode === "draft-pr" ? body.mode : undefined;
  const pageNotes: Record<string, string> = {};
  if (body.pageNotes && typeof body.pageNotes === "object") {
    for (const [page, note] of Object.entries(body.pageNotes as Record<string, unknown>)) if (text(note, 4000)) pageNotes[page] = text(note, 4000);
  }
  try {
    const result = await sendToEngineers(root, {
      title,
      notes: text(body.notes, 8000),
      pageNotes,
      ...(isRepoName(body.to) ? { to: body.to } : {}),
      ...(mode ? { mode } : {}),
      noSend: body.noSend === true,
      ...(deps.run ? { run: deps.run } : {}),
      ...(deps.screenshot !== undefined ? { screenshot: deps.screenshot } : {}),
    });
    return [
      200,
      {
        rel: result.pkg.rel,
        pushed: result.pushed,
        ...(result.commit ? { commit: result.commit } : {}),
        ...(result.url ? { url: result.url } : {}),
        ...(result.pkg.screenshotsSkipped ? { screenshotsSkipped: result.pkg.screenshotsSkipped } : {}),
      },
    ];
  } catch (e) {
    if (e instanceof HandoffSendError) return [400, { error: e.message }];
    return [500, { error: (e as Error).message }];
  }
}

export interface StaticHandoffDeps {
  run?: CommandRunner;
  screenshot?: Screenshotter | null;
}

export const createStaticHandoffRoutes =
  (deps: StaticHandoffDeps = {}): RouteFactory =>
  (ctx) =>
  (req, res, path) => {
    if (path !== STATIC_HANDOFF_PATH) return false;
    const root = ctx.projectRoot;
    if (!root) return reply(res, { error: "no project root" }, 404);
    if (isRead(req)) {
      if (!isStaticProject(root)) return reply(res, { static: false });
      const saved = readHandoffConfig(root);
      return reply(res, { static: true, ...saved, pages: listPages(root) });
    }
    if (req.method !== "POST") return reply(res, { error: "method not allowed" }, 405);
    if (!isStaticProject(root)) return reply(res, { error: "This project is not an HTML/CSS project." }, 409);
    void send(req, root, deps).then(([status, body]) => reply(res, body, status));
    return true;
  };
