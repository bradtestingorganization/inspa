/**
 * The CLI routes that have no command schema yet (#10 lands them area by area). `commands.test.ts` fails on a
 * route that is neither described nor listed here, and on an entry here that is described now or is no longer a
 * route, so this list only shrinks. `/api/x/*` stands for every route under `/api/x/`.
 */
export const NOT_YET_DESCRIBED: readonly string[] = [
  "/api/launcher",
  "/api/launcher/clone",
  "/api/launcher/devserver",
  "/api/launcher/devserver/cancel",
  "/api/launcher/devserver/logs",
  "/api/launcher/devserver/restart",
  "/api/launcher/devserver/session",
  "/api/launcher/devserver/start",
  "/api/launcher/devserver/stop",
  "/api/launcher/env/import",
  "/api/launcher/env/save",
  "/api/launcher/env/status",
  "/api/launcher/git/apple-tools",
  "/api/launcher/git/check",
  "/api/launcher/git/identity",
  "/api/launcher/github/login",
  "/api/launcher/github/logout",
  "/api/launcher/install/cancel",
  "/api/launcher/install/check",
  "/api/launcher/install/start",
  "/api/launcher/install/status",
  "/api/launcher/new",
  "/api/launcher/pull/describe",
  "/api/launcher/pull/prepare",
  "/api/launcher/pull/trust",
  "/api/launcher/repos",
];
