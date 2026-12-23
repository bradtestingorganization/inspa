/**
 * New project. `GET /api/launcher/new` → `{ folder }`, where new projects go. `POST /api/launcher/new {name, folder,
 * look | library | copyOf}` writes a new React app into `folder` (../starter.ts), commits it, and answers `{ path }`:
 * with its own parts in `look`, on `library`, or as a copy of the project at `copyOf`. The page then opens it like any other.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { LibraryAddError } from "../../library-add.js";
import { projectsRoot } from "../clone.js";
import type { LauncherRoute } from "../server.js";
import { checkProjectFolder, OpenError } from "../session.js";
import { copyProject, createProject, isFree, isLibrary, isLook } from "../starter.js";

export const routes: LauncherRoute[] = [
  { method: "GET", path: "/api/launcher/new", handle: () => ({ body: { folder: projectsRoot() } }) },
  {
    method: "POST",
    path: "/api/launcher/new",
    async handle({ json }) {
      const body = ((await json()) ?? {}) as { name?: unknown; folder?: unknown; look?: unknown; library?: unknown; copyOf?: unknown };
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
      if (!name) throw new OpenError(400, "Give the project a name.");
      if (typeof body.folder !== "string" || !path.isAbsolute(body.folder.trim())) throw new OpenError(400, "Give the full path of the folder to make it in.");
      const dir = path.resolve(body.folder.trim());
      if (!isFree(dir)) throw new OpenError(409, `There is already something in ${dir}. Choose another folder.`);
      if (body.copyOf !== undefined) {
        const from = checkProjectFolder(String(body.copyOf));
        const inside = path.relative(from, existsSync(dir) ? realpathSync(dir) : dir);
        if (!inside.startsWith("..") && !path.isAbsolute(inside)) throw new OpenError(400, "Choose a folder outside the project you copy.");
        const manifest = path.join(from, "package.json");
        if (existsSync(manifest) && /"workspace:/.test(readFileSync(manifest, "utf8")))
          throw new OpenError(409, "This project uses other packages of its workspace, so it can't be copied on its own.");
        return { body: { path: copyProject(from, dir, name).path } };
      }
      if (body.library !== undefined && !isLibrary(body.library)) throw new OpenError(400, "Inspa can't start a project with that library.");
      if (body.look !== undefined && !isLook(body.look)) throw new OpenError(400, "Inspa doesn't have that color, corner or lettering.");
      const start = { ...(isLook(body.look) ? { look: body.look } : {}), ...(isLibrary(body.library) ? { library: body.library } : {}) };
      const made = await createProject(dir, name, start).catch((e: unknown) => {
        throw e instanceof LibraryAddError ? new OpenError(502, e.message) : e;
      });
      return { body: { path: made.path } };
    },
  },
];
