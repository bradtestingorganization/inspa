/**
 * `GET /api/launcher/health`: is the launcher up, which version, and which projects it has open (#1464), and what
 * it runs on (#1469): `runtime: { node, npm, bundled }`, `bundled` true when that is the desktop app's own Node.
 */
import { buildIdentity } from "../reach.js";
import { launcherRuntime } from "../runtime.js";
import type { LauncherRoute } from "../server.js";

export const route: LauncherRoute = {
  method: "GET",
  path: "/api/launcher/health",
  handle: ({ launcher }) => ({
    body: {
      ok: true,
      name: "inspa-launcher",
      version: launcher.version,
      pid: process.pid,
      build: buildIdentity(),
      runtime: launcherRuntime(),
      projects: launcher.sessions.list().map((s) => ({ path: s.root, editorUrl: s.editorUrl })),
    },
  }),
};
