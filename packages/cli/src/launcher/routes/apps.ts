/**
 * Which app of a monorepo? What the launcher's "Choose an app" step asks before anything is opened (#1608).
 *
 * `POST /api/launcher/open` answers 300 with the list when a folder holds several apps (routes/open.ts, #1440),
 * but for any other folder it opens the project. The launcher page has to know *before* its set-up steps run
 * (install, env, the dev server: they must run for the app's folder, not the workspace's), so these two routes
 * only look:
 *
 * - `POST /api/launcher/apps {path}`: `{ chooseApp, root }`. `chooseApp` is exactly what the 300 of `/open` carries,
 *   `{ workspace, apps: [{ name, path, dir, framework }], remembered }`, when opening `path` would ask; else
 *   null (one app, a plain project, a folder that is not there: opening it says what is wrong). `root` is the
 *   folder opening `path` would start in when that is another folder (the workspace's only app, or the app
 *   `path` is inside), as `/open` answers it; else null.
 * - `GET /api/launcher/apps`: `{ workspaces: [{ workspace, name, app: { name, path, dir } }] }`: the workspaces
 *   whose remembered app is on the recent projects list, for the home's "Change app". `name` is the workspace
 *   folder's own name. A workspace that no longer has several apps, or whose remembered app is gone, is left out.
 *
 * Nothing is opened, started or written. The choice itself is remembered by `/open` when it is sent `app`.
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { rememberedApps, rememberedAppsPath, resolveApp } from "../../workspace/pick.js";
import { listRecents, recentsPath } from "../recents.js";
import type { LauncherContext, LauncherRoute } from "../server.js";
import { OpenError } from "../session.js";

export interface AppChoice {
  /** The workspace root. */
  workspace: string;
  apps: Array<{ name: string; path: string; dir: string; framework: string }>;
  /** The `path` of the app chosen last, or null. */
  remembered: string | null;
}

/**
 * What opening `folder` would do, without doing it: ask with this list (`chooseApp`), or start in another
 * folder (`root`), or neither (both null: the folder itself, or a folder that cannot be opened). Never throws.
 */
export function lookAt(folder: string, file: string = rememberedAppsPath()): { chooseApp: AppChoice | null; root: string | null } {
  try {
    if (!existsSync(folder) || !statSync(folder).isDirectory()) return { chooseApp: null, root: null };
    const resolved = resolveApp({ cwd: realpathSync(folder), file });
    if (resolved.kind === "dir") return { chooseApp: null, root: resolved.how === "cwd" ? null : resolved.dir };
    return {
      chooseApp: {
        workspace: resolved.workspace.root,
        apps: resolved.apps.map((a) => ({ name: a.name, path: a.path, dir: a.dir, framework: a.framework })),
        remembered: resolved.remembered?.path ?? null,
      },
      root: null,
    };
  } catch {
    return { chooseApp: null, root: null };
  }
}

// The recents route's own key (routes/recents.ts RECENTS_FILE_KEY): tests point the list somewhere else with it.
const recentsFile = (launcher: LauncherContext): string => (launcher.state.get("recents.file") as string | undefined) ?? recentsPath();

export const routes: LauncherRoute[] = [
  {
    method: "POST",
    path: "/api/launcher/apps",
    async handle({ json }) {
      const folder = ((await json()) as { path?: unknown } | null)?.path;
      if (typeof folder !== "string" || !folder.trim() || !path.isAbsolute(folder)) throw new OpenError(400, 'Send the project folder as {"path": "/full/path"}.');
      return { body: lookAt(folder) };
    },
  },
  {
    method: "GET",
    path: "/api/launcher/apps",
    handle({ launcher }) {
      const file = rememberedAppsPath();
      let recent: Set<string>;
      try {
        recent = new Set(listRecents(recentsFile(launcher)).filter((r) => !r.missing).map((r) => r.path));
      } catch {
        recent = new Set();
      }
      const workspaces = Object.entries(rememberedApps(file)).flatMap(([root, appPath]) => {
        if (!recent.has(path.join(root, appPath))) return [];
        const choice = lookAt(root, file).chooseApp;
        const app = choice?.apps.find((a) => a.path === appPath);
        if (!choice || !app || choice.remembered !== appPath) return [];
        return [{ workspace: root, name: path.basename(root), app: { name: app.name, path: app.path, dir: app.dir } }];
      });
      return { body: { workspaces } };
    },
  },
];
