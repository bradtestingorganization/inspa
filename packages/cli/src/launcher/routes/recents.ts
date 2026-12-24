/**
 * Recent projects routes of the desktop launcher (#1483); the store itself is ../recents.ts.
 *
 * - `GET /api/launcher/recents`: `{ projects: [{ path, name, repo?, lastOpened, framework, missing }] }`,
 *   newest first. `missing` is true when the folder is no longer there; it stays listed until removed.
 * - `POST /api/launcher/recents {path, replaces?}`: record that a project is being opened (the launcher
 *   page sends it for every open it starts). `replaces` is the path of a missing entry this folder was
 *   located for. 422 with the reason when the folder is not a project (with `askUrl: true` when it may be one, as open.ts). Answers the new list.
 * - `POST /api/launcher/recents/remove {path}`: take one project off the list. Nothing on disk is touched
 *   except the list. Answers the new list.
 *
 * Tests point the store somewhere else with `launcher.state.set("recents.file", path)`.
 */
import path from "node:path";
import { listRecents, recentsPath, recordRecent, removeRecent } from "../recents.js";
import type { LauncherContext, LauncherRoute } from "../server.js";
import { OpenError } from "../session.js";

export const RECENTS_FILE_KEY = "recents.file";

export const recentsFile = (launcher: LauncherContext): string => (launcher.state.get(RECENTS_FILE_KEY) as string | undefined) ?? recentsPath();

function folderIn(body: unknown, field: "path" | "replaces"): string {
  const value = (body as Record<string, unknown> | null)?.[field];
  if (typeof value !== "string" || !value.trim() || !path.isAbsolute(value)) {
    throw new OpenError(400, `Send the project folder as {"${field}": "/full/path"}.`);
  }
  return value;
}

export const routes: LauncherRoute[] = [
  {
    method: "GET",
    path: "/api/launcher/recents",
    handle: ({ launcher }) => ({ body: { projects: listRecents(recentsFile(launcher)) } }),
  },
  {
    method: "POST",
    path: "/api/launcher/recents",
    async handle({ json, launcher }) {
      const body = await json();
      const folder = folderIn(body, "path");
      const replaces = (body as { replaces?: unknown }).replaces === undefined ? undefined : folderIn(body, "replaces");
      const file = recentsFile(launcher);
      // Undo of a removal: back where it stood.
      const { lastOpened } = body as { lastOpened?: unknown };
      const now = typeof lastOpened === "string" && !Number.isNaN(Date.parse(lastOpened)) ? new Date(lastOpened) : undefined;
      try {
        recordRecent(file, folder, { replaces, ...(now ? { now } : {}) });
      } catch (e) {
        // A folder that is there, but whose app Inspa can't place: it opens on the address the app runs on (open.ts).
        if (e instanceof OpenError && (e as { askUrl?: boolean }).askUrl) return { status: e.status, body: { error: e.message, askUrl: true } };
        throw e;
      }
      return { body: { projects: listRecents(file) } };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/recents/remove",
    async handle({ json, launcher }) {
      const file = recentsFile(launcher);
      const folder = folderIn(await json(), "path");
      const removed = listRecents(file);
      removeRecent(file, folder);
      const projects = listRecents(file);
      return { body: { projects, removed: removed.find((r) => !projects.some((p) => p.path === r.path)) ?? null } };
    },
  },
];
