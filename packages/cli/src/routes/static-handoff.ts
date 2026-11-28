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
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { HandoffSendError, isRepoName, listPages, readHandoffConfig, sendToEngineers, type HandoffMode } from "../static/handoff.js";
import { isStaticProject } from "../static/project.js";
import { isRead, reply, type RouteFactory } from "./types.js";

export const STATIC_HANDOFF_PATH = "/api/static/handoff";

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

async function send(req: IncomingMessage, root: string, deps: StaticHandoffDeps): Promise<[number, unknown]> {
  let body: Record<string, unknown>;
  try {
    body = (await readJsonBody(req, { maxBytes: 200_000, empty: {} })) as Record<string, unknown>;
  } catch (e) {
    return [bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }];
  }
  const title = text(body.title, 120);
  if (!title) return [400, { error: "Give the hand-off a title, e.g. \"New pricing page\"." }];
  if (body.to !== undefined && body.to !== "" && !isRepoName(body.to)) return [400, { error: "Write the engineers' repository as owner/name." }];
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
