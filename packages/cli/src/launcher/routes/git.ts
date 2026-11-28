/**
 * The git check for the desktop launcher (#1473); the work is ../git-preflight.ts, the step that shows it is
 * packages/ui/src/launcher/steps/git.tsx.
 *
 * - `POST /api/launcher/git/check {path}` answers a `GitPreflight`: `{ ok, platform, git: { state, version,
 *   minVersion }, identity: { state, name, email, inRepo }, problem }`. `ok: true` means git works and the
 *   step is skipped. `problem` is `{ code, title, message, action, blocking }` in plain words, where
 *   `action.kind` is `apple-install`, `link` (with `url` and `label`), `identity` or `recheck`. A missing
 *   name and email is a problem with `blocking: false` and `ok` still true: a project opens without them.
 *   The check starts nothing and never opens a system dialog, so it is safe to call again and again.
 * - `POST /api/launcher/git/identity {path, name, email, scope}` saves the name and email commits are signed
 *   with, for this project only (`scope: "project"`) or for every project (`"computer"`), and answers the
 *   check again. The caller chooses the scope; there is no default.
 * - `POST /api/launcher/git/apple-tools` (a Mac only) opens Apple's installer for the developer tools and
 *   answers `{ started, message }` at once. The page then calls `check` until git is there.
 *
 * A refusal is `{ error: <plain words> }` with a 4xx/5xx status, as for every launcher route.
 */
import path from "node:path";
import { gitPreflight, GitPreflightError, setIdentity, startAppleInstall } from "../git-preflight.js";
import type { LauncherRoute } from "../server.js";

function folderOf(body: unknown): string {
  const folder = (body as { path?: unknown } | null)?.path;
  if (typeof folder !== "string" || !folder.trim() || !path.isAbsolute(folder)) throw new GitPreflightError(400, 'Send the project folder as {"path": "/full/path"}.');
  return folder;
}

export const routes: LauncherRoute[] = [
  {
    method: "POST",
    path: "/api/launcher/git/check",
    handle: async ({ json }) => ({ body: await gitPreflight(folderOf(await json())) }),
  },
  {
    method: "POST",
    path: "/api/launcher/git/identity",
    async handle({ json }) {
      const body = (await json()) as { name?: unknown; email?: unknown; scope?: unknown } | null;
      return { body: await setIdentity({ folder: folderOf(body), name: body?.name, email: body?.email, scope: body?.scope }) };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/git/apple-tools",
    handle: async () => ({ body: await startAppleInstall() }),
  },
];
