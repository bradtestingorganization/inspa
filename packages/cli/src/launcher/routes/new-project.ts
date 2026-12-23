/**
 * New project. `GET /api/launcher/new` → `{ folder }`, where new projects go. `POST /api/launcher/new {name, folder,
 * look | library | copyOf}` writes a new React app into `folder` (../starter.ts), commits it, and answers `{ path }`:
 * with its own parts in `look`, on `library`, or as a copy of the project at `copyOf`. The page then opens it like any other.
 */
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { LibraryAddError } from "../../library-add.js";
import { projectsRoot } from "../clone.js";
import type { LauncherRoute } from "../server.js";
import { checkProjectFolder, OpenError } from "../session.js";
import { copyProject, createProject, isFree, isLibrary, isLook } from "../starter.js";

/** Why the project's folder couldn't be written, in words for the person making it. */
function whyNotMade(e: unknown, dir: string): unknown {
  const { code, syscall } = (e ?? {}) as NodeJS.ErrnoException;
  if (e instanceof LibraryAddError) return new OpenError(502, e.message);
  if (e instanceof OpenError || !code) return e;
  if (syscall?.startsWith("spawn"))
    return new OpenError(500, "Git isn't on this computer, and Inspa needs it to keep your changes. Install it, then try again.");
  if (code === "ENOSPC") return new OpenError(507, "There isn't enough free space on this computer. Free up some space, then try again.");
  return new OpenError(400, `Inspa can't make a folder at ${dir}. Choose another folder.`);
}

export const routes: LauncherRoute[] = [
  { method: "GET", path: "/api/launcher/new", handle: () => ({ body: { folder: projectsRoot() } }) },
  {
    method: "POST",
    path: "/api/launcher/new",
    async handle({ json, res }) {
      const body = ((await json()) ?? {}) as { name?: unknown; folder?: unknown; look?: unknown; library?: unknown; copyOf?: unknown };
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
      if (!name) throw new OpenError(400, "Give the project a name.");
      const folder = typeof body.folder === "string" ? body.folder.trim().replace(/^~(?=$|[\\/])/, homedir()) : "";
      if (!path.isAbsolute(folder)) throw new OpenError(400, "Give the full path of the folder to make it in.");
      const dir = path.resolve(folder);
      if (!isFree(dir)) throw new OpenError(409, `There is already something in ${dir}. Choose another folder.`);
      if (body.copyOf !== undefined) {
        const from = checkProjectFolder(String(body.copyOf));
        const inside = path.relative(from, existsSync(dir) ? realpathSync(dir) : dir);
        if (!inside.startsWith("..") && !path.isAbsolute(inside)) throw new OpenError(400, "Choose a folder outside the project you copy.");
        const manifest = path.join(from, "package.json");
        if (existsSync(manifest) && /"workspace:/.test(readFileSync(manifest, "utf8")))
          throw new OpenError(409, "This project uses other packages of its workspace, so it can't be copied on its own.");
        try {
          return { body: { path: copyProject(from, dir, name).path } };
        } catch (e) {
          throw whyNotMade(e, dir);
        }
      }
      if (body.library !== undefined && !isLibrary(body.library)) throw new OpenError(400, "Inspa can't start a project with that library.");
      if (body.look !== undefined && !isLook(body.look)) throw new OpenError(400, "Inspa doesn't have that color, corner or lettering.");
      const start = { ...(isLook(body.look) ? { look: body.look } : {}), ...(isLibrary(body.library) ? { library: body.library } : {}) };
      const made = await createProject(dir, name, start).catch((e: unknown) => {
        throw whyNotMade(e, dir);
      });
      // Cancelled meanwhile (a library's parts can take a minute): the person didn't want it.
      if (res.destroyed) return void rmSync(dir, { recursive: true, force: true });
      return { body: { path: made.path } };
    },
  },
];
