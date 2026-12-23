/**
 * `POST /api/launcher/open {path, url?, ca?, app?}`: open a project folder (#1464).
 *
 * Starts that folder's Inspa session (session.ts; one per project, reused when already open, restarted when the
 * request names another `url` or `ca` than the one it runs with, #851) and
 * answers `{editorUrl}`. `url` attaches to a dev server that is already running instead of starting
 * one. `ca` (#851) is the full path of a company CA's certificate, for an https `url` (a staging server signed by
 * that CA): the session trusts it (`inspa --ca`), and it is checked before anything starts. 400 for a malformed request, 422 with a plain-words reason for a folder that can't be opened
 * (missing, a file, an app Inspa can't place: then the body also has `askUrl: true`, and the same request with the `url`
 * the app runs on opens it, #1388), 500 with the project's own message when it fails to start.
 *
 * Monorepos (#1440, ../../workspace/pick.ts): a folder that is not an app itself opens the app it is
 * inside, or the workspace's only app. When the workspace has several, nothing is opened: the answer is
 * 300 `{ error, chooseApp: { workspace, apps: [{ name, path, dir, framework }], remembered } }`
 * (`remembered` is the `path` of the app chosen last, or null), and the caller sends the request again
 * with `app` (a name or a `path` from that list). `app` that names no app is a 422 with the list in words.
 * The session runs in the app's folder; when that is not the folder that was sent, the answer names it: `{ editorUrl, root }`.
 *
 * `note` (#1532, ON-2): what the support matrix says about the app's stack when it is not plain "supported", e.g. Next 16
 * on Turbopack, or React 19.0 with no build plugin (then with `fix` and the `inspa init` diff as `init`): `{ text, fix?,
 * init? }`, exactly what the CLI prints when it starts (../../support-note.ts). Left out for a supported stack.
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { PickError, rememberApp, rememberedAppsPath, resolveApp } from "../../workspace/pick.js";
import type { LauncherRoute } from "../server.js";
import { closeOthers } from "./devserver.js";
import { openNote } from "../../support-note.js";
import { checkSessionCa, OpenError } from "../session.js";

const isFolder = (p: string): boolean => {
  try {
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The folder to start the session in: `folder` itself, or the workspace app picked for it. Throws the 300 / 422 above. */
function projectFolder(folder: string, app: string | undefined): string {
  // A folder that is not there is refused by the session, in its own words.
  if (!isFolder(folder)) return folder;
  const file = rememberedAppsPath();
  let resolved: ReturnType<typeof resolveApp>;
  try {
    resolved = resolveApp({ cwd: realpathSync(folder), app, file });
  } catch (e) {
    // The CLI's sentence, in this route's words: the field is "app", not a flag.
    if (e instanceof PickError) throw new OpenError(422, e.message.replace(/^--app /, '"app" ').replace("Pass a name", "Send a name"));
    throw e;
  }
  if (resolved.kind === "choose") {
    const { workspace, apps, remembered } = resolved;
    throw Object.assign(new OpenError(300, `${folder} has ${apps.length} apps. Choose one: ${apps.map((a) => a.name).join(", ")}.`), {
      chooseApp: {
        workspace: workspace.root,
        apps: apps.map((a) => ({ name: a.name, path: a.path, dir: a.dir, framework: a.framework })),
        remembered: remembered?.path ?? null,
      },
    });
  }
  if (resolved.how === "flag" && resolved.app && !resolved.workspace.single) rememberApp(file, resolved.workspace.root, resolved.app.path);
  return resolved.how === "cwd" ? folder : resolved.dir;
}

export const route: LauncherRoute = {
  method: "POST",
  path: "/api/launcher/open",
  async handle({ json, launcher }) {
    const body = (await json()) as { path?: unknown; url?: unknown; ca?: unknown; app?: unknown } | null;
    const folder = body?.path;
    if (typeof folder !== "string" || !folder.trim()) throw new OpenError(400, 'Send the project folder as {"path": "/full/path"}.');
    if (!path.isAbsolute(folder)) throw new OpenError(400, `"path" must be a full path starting from the root of the disk (got "${folder}").`);
    const url = body?.url;
    if (url !== undefined) {
      let ok = typeof url === "string";
      try {
        ok &&= /^https?:$/.test(new URL(url as string).protocol);
      } catch {
        ok = false;
      }
      if (!ok) throw new OpenError(400, '"url" must be a full URL like http://localhost:5173.');
    }
    const ca = checkSessionCa(body?.ca, url as string | undefined);
    const app = body?.app;
    if (app !== undefined && (typeof app !== "string" || !app.trim()))
      throw new OpenError(400, '"app" must be the name or folder of one of the workspace\'s apps.');
    let target: string;
    try {
      target = projectFolder(folder, app);
    } catch (e) {
      const choose = (e as { chooseApp?: unknown }).chooseApp;
      if (e instanceof OpenError && choose) return { status: e.status, body: { error: e.message, chooseApp: choose } };
      throw e;
    }
    let session: Awaited<ReturnType<typeof launcher.sessions.open>>;
    try {
      session = await launcher.sessions.open(target, url as string | undefined, ca);
    } catch (e) {
      // #1388: a folder Inspa can't place opens on the address its app runs on; the answer says so for the launcher.
      if (e instanceof OpenError && (e as { askUrl?: boolean }).askUrl) return { status: e.status, body: { error: e.message, askUrl: true } };
      throw e;
    }
    void closeOthers(launcher, session.root).catch(() => undefined);
    // What the support matrix says about the app's stack (#1532): the same note the CLI prints on start, none when supported.
    const note = isFolder(target) ? openNote(realpathSync(target)) : null;
    return { body: { editorUrl: session.editorUrl, ...(target === folder ? {} : { root: target }), ...(note ? { note } : {}) } };
  },
};
