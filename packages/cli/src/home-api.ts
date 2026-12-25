/**
 * The projects the editor can switch to (protocol `commands/home.ts`): `GET /api/home/recents` is Home's list of
 * projects (`launcher/recents.ts`, `<configDir>/recents.json`), newest first, read-only (#1296). It sends every entry,
 * missing folders and the open project too; the editor leaves those out of Switch to.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { listHomeRecentsCommand } from "@inspa/protocol";
import { sendJson } from "./edit-routes/shared.js";
import { listRecents, recentsPath } from "./launcher/recents.js";
import { projectName } from "./routes/meta.js";

export const HOME_RECENTS_PATH = "/api/home/recents";

export interface HomeApiOptions {
  /** The launcher's recent projects file; default `<configDir>/recents.json` (`recentsPath()`). */
  recentsFile?: string;
}

export function handleHomeApi(req: IncomingMessage, res: ServerResponse, opts: HomeApiOptions = {}): boolean {
  const url = new URL(req.url ?? "/", "http://local");
  return url.pathname === HOME_RECENTS_PATH && homeRecents(res, req.method ?? "GET", opts);
}

/** The launcher's recent projects, as its Recent projects list shows them: only the fields Switch to needs. */
function homeRecents(res: ServerResponse, method: string, opts: HomeApiOptions): true {
  if (method !== "GET" && method !== "HEAD") {
    sendJson(res, 405, { ok: false, error: "method-not-allowed", reason: "Recent projects are only read here; opening a project records it." });
    return true;
  }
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
