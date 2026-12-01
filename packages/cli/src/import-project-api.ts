/**
 * Bring an AI-built app (v0, Lovable, Bolt, Replit, Figma Make) in as a real project (PF "Open anything"):
 *
 *   POST /api/import/project { source: "git" | "folder", location, name?, url? }
 *     -> { ok, root, framework, editorUrl, installed }
 *
 * `git`: an https (or ssh) repository address is cloned into the projects folder (`INSPA_PROJECTS_DIR`, else
 * `~/Inspa`); `folder`: a folder or .zip already on this computer (a zip is unpacked beside the projects). The
 * packages are installed when node_modules is missing, the framework is detected, and the project is opened as its own
 * Inspa session (with `url`, a deployed preview or staging build the repo's sources map to: `inspa --url`; the same child process `inspa` starts in that folder, which starts the dev server). The reply's
 * `editorUrl` is where the editor for that project lives. Refusals are plain sentences, never git output.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { detectFramework } from "./devserver.js";
import { projectsRoot } from "./launcher/clone.js";
import { runInstall } from "./launcher/install.js";
import { detectPackageManager, installState } from "./launcher/package-manager.js";
import { checkSessionCa, createProjectSessions, OpenError, type ProjectSessions } from "./launcher/session.js";
import { isStaticProject } from "./static/project.js";
import { readBody, sendJson } from "./edit-routes/shared.js";

export const IMPORT_PROJECT_PATH = "/api/import/project";

/** A repository address git can clone: https, or ssh in either spelling. Never an option or a local path. */
const GIT_URL = /^(file:\/\/\/\S+|https:\/\/[^\s/]+\/\S+|git@[^\s:]+:\S+|ssh:\/\/\S+)$/;

class ImportError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/\.git$/, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "") || "project";

/** An empty folder under `root` named after `base`; `-2`, `-3` when taken. */
function freshDir(root: string, base: string): string {
  mkdirSync(root, { recursive: true });
  let dir = path.join(root, base);
  for (let i = 2; existsSync(dir); i++) dir = path.join(root, `${base}-${i}`);
  return dir;
}

function run(cmd: string, args: string[], cwd?: string): { ok: boolean; out: string } {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 600_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** If the app is one folder deeper (a zip's single top folder), that folder. */
function appRoot(dir: string): string {
  const entries = readdirSync(dir).filter((n) => !n.startsWith(".") && n !== "__MACOSX");
  const only = entries.length === 1 ? path.join(dir, entries[0]!) : null;
  if (only && statSync(only).isDirectory() && !existsSync(path.join(dir, "package.json"))) return only;
  return dir;
}

export interface ImportProjectOptions {
  sessions?: ProjectSessions;
  /** Where projects go; default the launcher's. */
  root?: string;
}

export function createImportProjectApi(opts: ImportProjectOptions = {}) {
  let sessions = opts.sessions;
  const projects = () => opts.root ?? projectsRoot();

  async function bringIn(source: string, location: string, name?: string, preview?: string, ca?: string) {
    let dir: string;
    if (source === "git") {
      if (!GIT_URL.test(location)) throw new ImportError(400, "Paste the repository's web address, like https://github.com/you/your-app.");
      dir = freshDir(projects(), slug(name ?? location.split(/[/:]/).filter(Boolean).pop() ?? "project"));
      const r = run("git", ["clone", "--depth", "1", "--", location, dir]);
      if (!r.ok) throw new ImportError(422, "Couldn't download that repository. Check the address, and that it is public or you are signed in to GitHub.");
    } else if (source === "folder") {
      if (!path.isAbsolute(location) || !existsSync(location))
        throw new ImportError(422, `There is nothing at ${location}. Give the full path of the folder or .zip.`);
      if (statSync(location).isDirectory()) dir = location;
      else if (/\.zip$/i.test(location)) {
        dir = freshDir(projects(), slug(name ?? path.basename(location, path.extname(location))));
        mkdirSync(dir, { recursive: true });
        // bsdtar (Windows 10+, macOS) and GNU tar with zip support both read zip files.
        const r = run("tar", ["-xf", location, "-C", dir]);
        if (!r.ok) throw new ImportError(422, "Couldn't unpack that zip.");
      } else throw new ImportError(422, "Choose a project folder or a .zip of one.");
    } else throw new ImportError(400, "Import from a repository address or a folder.");
    dir = appRoot(dir);
    const framework = detectFramework(dir) ?? (isStaticProject(dir) ? "html" : null);
    if (!framework) throw new ImportError(422, "That doesn't look like a web app inspa can open: it has no vite.config or next.config, and no index.html.");
    let installed = false;
    // A preview URL (#851) replaces the dev server: the clone is only where the sources and the edits live.
    if (!preview && existsSync(path.join(dir, "package.json")) && installState(dir).needed) {
      const pm = detectPackageManager(dir);
      const res = await runInstall({ dir: pm.root, pm: pm.name }).result;
      if (!res.ok) throw new ImportError(422, "The app's packages couldn't be installed. Open its folder in a terminal and run the install to see why.");
      installed = true;
    }
    sessions ??= createProjectSessions();
    try {
      const s = await sessions.open(dir, preview, ca);
      return { ok: true, root: s.root, framework, editorUrl: s.editorUrl, installed };
    } catch (e) {
      if (e instanceof OpenError) throw new ImportError(e.status === 500 ? 502 : 422, e.message);
      throw e;
    }
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    if (new URL(req.url ?? "/", "http://x").pathname !== IMPORT_PROJECT_PATH) return false;
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, reason: "method-not-allowed", error: "Import is a POST" });
      return true;
    }
    try {
      const raw = await readBody(req);
      let b: Record<string, unknown>;
      try {
        b = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
      } catch {
        throw new ImportError(400, "That request wasn't valid.");
      }
      const preview = typeof b.url === "string" && b.url.trim() ? b.url.trim() : undefined;
      if (preview && !/^https?:\/\/[^\s/]+/i.test(preview)) throw new ImportError(400, "A preview URL starts with https://");
      // A company CA for that preview (#851): checked before anything is cloned, so a wrong file costs nothing.
      let ca: string | undefined;
      try {
        ca = checkSessionCa(b.ca, preview);
      } catch (e) {
        if (e instanceof OpenError) throw new ImportError(e.status, e.message);
        throw e;
      }
      sendJson(res, 200, await bringIn(String(b.source ?? ""), String(b.location ?? "").trim(), typeof b.name === "string" ? b.name : undefined, preview, ca));
    } catch (e) {
      if (e instanceof ImportError) sendJson(res, e.status, { ok: false, reason: "import-failed", error: e.message });
      else {
        if (process.env.INSPA_PROXY_DEBUG) console.error(e);
        sendJson(res, 500, { ok: false, reason: "import-failed", error: "Couldn't bring that in. Try again." });
      }
    }
    return true;
  };
}
