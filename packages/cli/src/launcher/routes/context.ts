/**
 * The context of a project on Home, whether or not it is open: what every design's agent reads. The same commands as in
 * the editor (`context-api.ts`), at `/api/launcher/context` with the project's folder as `?path=`.
 */
import { createContextApi } from "../../context-api.js";
import { listRecents } from "../recents.js";
import type { LauncherCall, LauncherRoute } from "../server.js";
import { checkProjectFolder, OpenError } from "../session.js";
import { recentsFile } from "./recents.js";

const BASE = "/api/launcher/context";

async function handle({ req, res, url, launcher }: LauncherCall): Promise<void> {
  const asked = url.searchParams.get("path");
  const project = listRecents(recentsFile(launcher)).find((p) => p.path === asked);
  if (!project) throw new OpenError(404, "This project isn't on Home any more.");
  await createContextApi(checkProjectFolder(project.path), null, { base: BASE })(req, res);
}

export const routes: LauncherRoute[] = [
  { method: "GET", path: "/api/launcher/context", handle },
  { method: "POST", path: "/api/launcher/context", handle },
  { method: "DELETE", path: "/api/launcher/context", handle },
  { method: "GET", path: "/api/launcher/context/*", handle },
  { method: "POST", path: "/api/launcher/context/*", handle },
];
