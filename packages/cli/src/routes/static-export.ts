/**
 * Export for an HTML/CSS project (#381; the logic is `@inspa/core`'s html-export, #301 and #566).
 *
 * - `GET /api/static/export` → `{ static, targets }`: whether this project is HTML/CSS and the export targets the
 *   server serves (`EXPORT_TARGETS`, empty when it isn't), so the Export menu lists only what works.
 * - `POST /api/static/export { target? }` → the download: 200 `application/zip` attachment named after the folder
 *   (warnings in `X-Inspa-Export-Warnings`, a URI-encoded JSON array), 400 for an unknown target or a body that is
 *   not JSON, 409 when the project is not HTML/CSS, 500 when the folder can't be read. No body means `zip`.
 */
import type { ServerResponse } from "node:http";
import { EXPORT_TARGETS, staticExportResponse, type ExportResponse } from "@inspa/core";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody, sendJson } from "../http.js";
import { isStaticProject } from "../static/project.js";
import { isRead, reply, type RouteFactory } from "./types.js";

export const STATIC_EXPORT_PATH = "/api/static/export";

function send(res: ServerResponse, out: ExportResponse): void {
  res.writeHead(out.status, out.headers);
  res.end(out.body);
}

export const createStaticExportRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== STATIC_EXPORT_PATH) return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  const isStatic = isStaticProject(root);
  if (isRead(req)) return reply(res, { static: isStatic, targets: isStatic ? EXPORT_TARGETS : [] });
  if (req.method !== "POST") return reply(res, { error: "method not allowed" }, 405);
  if (!isStatic) return reply(res, { error: "This project is not an HTML/CSS project." }, 409);
  void readJsonBody(req, { maxBytes: 10_000, empty: {} }).then(
    (body) => {
      // Checked here too so the reply never quotes the request (#1572); core's 400 names the value it got.
      const target = (body as { target?: unknown } | null)?.target;
      if (target !== undefined && !(EXPORT_TARGETS as readonly unknown[]).includes(target)) {
        return sendJson(res, 400, { error: `Unknown export target; expected one of: ${EXPORT_TARGETS.join(", ")}.` });
      }
      send(res, staticExportResponse(root, body));
    },
    (e: unknown) => sendJson(res, bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }),
  );
  return true;
};
