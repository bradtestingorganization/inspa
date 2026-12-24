/** Settings and Agents on Home, for the project `?path=` names: ../setup.ts. */
import type { LauncherCall, LauncherRoute } from "../server.js";
import { checkProjectFolder, OpenError } from "../session.js";
import { SETUP_PATH, setupReply } from "../setup.js";

async function handle({ req, url, path, json }: LauncherCall) {
  const folder = url.searchParams.get("path");
  const reply = await setupReply(folder ? checkProjectFolder(folder) : null, req.method ?? "GET", path.slice(SETUP_PATH.length), () => json());
  if (!reply) throw new OpenError(404, "Not found.");
  return reply;
}

export const routes: LauncherRoute[] = [
  { method: "GET", path: "/api/launcher/setup", handle },
  { method: "POST", path: "/api/launcher/setup", handle },
  { method: "GET", path: "/api/launcher/setup/agents", handle },
  { method: "POST", path: "/api/launcher/setup/agents", handle },
  { method: "GET", path: "/api/launcher/setup/licenses", handle },
  { method: "GET", path: "/api/launcher/setup/about", handle },
  { method: "GET", path: "/api/launcher/setup/accounts", handle },
  { method: "POST", path: "/api/launcher/setup/accounts/*", handle },
  { method: "GET", path: "/api/launcher/setup/github", handle },
  { method: "POST", path: "/api/launcher/setup/github/*", handle },
  { method: "GET", path: "/api/launcher/setup/figma", handle },
  { method: "POST", path: "/api/launcher/setup/figma/*", handle },
];
