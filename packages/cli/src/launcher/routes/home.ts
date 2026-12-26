/**
 * Home: the projects with their designs, read from disk, so a project shows the same whether or not it runs.
 *
 * - `GET /api/launcher/home`: `{ projects: HomeProject[] }`, last opened first. `?prs=1` also asks `gh` how the
 *   designs' pull requests stand, which takes longer.
 * - `GET /api/launcher/home/picture?path=&slug=`: the last picture Inspa took of a design (`original`: of the project).
 * - `GET /api/launcher/home/pages?path=`: the pages found in the project's code.
 * - `POST /api/launcher/home/design {path, slug}`: in a project that is open, open that design, in the tab `tab`; without `slug`, a new one.
 * - `POST /api/launcher/home/design/delete {path, slug, stop?}`: delete a design. 409 while the agent works in it, unless `stop`.
 * - `POST /api/launcher/home/tabs {paths}`: the projects that have a tab in Inspa's window. They stay up when another one opens.
 * - `POST /api/launcher/home/close {path, stop?}`: close a project that is running: its canvas and its app stop. 409 while
 *   the agent works in it, unless `stop`.
 * - `POST /api/launcher/home/trash {path}`: move the project's folder to the computer's Trash, and take it off Home.
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import {
  designsUnavailable,
  libraryDesign,
  discoverRoutes,
  listDesigns,
  newPrototypes,
  originalApp,
  removeDesign,
  sessionStatus,
  startedHere,
  type Session,
} from "@inspa/core";
import { ORIGINAL_APP } from "@inspa/protocol";
import { SHOT_CACHE_DIR } from "../../canvas-shot-api.js";
import { githubPrReader } from "../../github-runner.js";
import { TOKEN_HEADER } from "../../guard.js";
import { readServerInfo } from "../../selection-api.js";
import { changesOf } from "../../session-state.js";
import { projectName } from "../../routes/meta.js";
import { Thread } from "../../thread.js";
import { listRecents, removeRecent } from "../recents.js";
import type { LauncherContext, LauncherRoute } from "../server.js";
import { checkProjectFolder, OpenError, projectFramework } from "../session.js";
import { moveToTrash } from "../trash.js";
import { agentWorking, closeProject, setTabs } from "./devserver.js";
import { recentsFile } from "./recents.js";

/** Smaller than this is a picture of a part of a page. */
const PAGE_WIDTH = 1000;

/** The newest picture of a whole page in `root`, or null. */
function pictureOf(root: string): { file: string; at: number } | null {
  const dir = path.join(root, SHOT_CACHE_DIR);
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".png"));
  } catch {
    // no pictures yet
  }
  const files = [path.join(root, ".inspa", "cache", "menu.png"), ...names.map((f) => path.join(dir, f))].flatMap((file) => {
    const st = statSync(file, { throwIfNoEntry: false });
    return st ? [{ file, at: Math.round(st.mtimeMs) }] : [];
  });
  return files.sort((a, b) => b.at - a.at).find((f) => wholePage(f.file)) ?? null;
}

function wholePage(file: string): boolean {
  const head = Buffer.alloc(24);
  const fd = openSync(file, "r");
  try {
    if (readSync(fd, head, 0, 24, 0) < 24) return false;
  } finally {
    closeSync(fd);
  }
  const [width, height] = [head.readUInt32BE(16), head.readUInt32BE(20)];
  return width >= PAGE_WIDTH && height <= width;
}

async function designOf(s: Session, prs: boolean) {
  const [{ status, pr }, prototypes, changes] = await Promise.all([sessionStatus(s, prs ? githubPrReader() : null), newPrototypes(s), changesOf(s)]);
  return {
    slug: s.design!.slug,
    name: s.name,
    changes,
    prototypes: prototypes.length,
    status,
    ...(pr ? { pr: { number: pr.number } } : {}),
    picture: pictureOf(s.root)?.at ?? null,
    lastUsed: [s.createdAt, s.activeAt ?? "", s.checkpoints.at(-1)!.at].sort().at(-1)!,
  };
}

async function projectOf(launcher: LauncherContext, recent: ReturnType<typeof listRecents>[number], prs: boolean) {
  const { path: root, name, repo, missing } = recent;
  const project = {
    path: root,
    name: projectName(root) ?? name,
    ...(repo ? { repo } : {}),
    missing,
    running: launcher.sessions.list().some((s) => s.root === root),
  };
  if (missing) return { ...project, branch: null, picture: null, designs: [] };
  const unavailable = await designsUnavailable(root);
  const [original, designs, library, direct] = unavailable
    ? [null, [], undefined, false]
    : await Promise.all([
        originalApp(root).catch(() => null),
        libraryDesign(root).then(async (library) => Promise.all((await listDesigns(root)).filter((s) => s.id !== library?.id).map((s) => designOf(s, prs)))),
        libraryDesign(root).then((s) => s && designOf(s, prs)),
        startedHere(root),
      ]);
  return {
    ...project,
    branch: original?.baseRef ?? null,
    /** Inspa started it, and changes go into the project itself. */
    ...(direct ? { direct } : {}),
    /** Why there is no New design, in a sentence. */
    ...(unavailable ? { noDesigns: unavailable.message } : {}),
    picture: pictureOf(root)?.at ?? null,
    /** What was changed in the project's library; none until something was. */
    ...(library ? { library } : {}),
    designs: designs.sort((a, b) => b.lastUsed.localeCompare(a.lastUsed)),
  };
}

const folder = (value: unknown): string => {
  if (typeof value !== "string" || !path.isAbsolute(value)) throw new OpenError(400, 'Send the project folder as "path": "/full/path".');
  return checkProjectFolder(value);
};

const FRAMEWORKS: Record<string, string> = {
  vite: "Vite",
  next: "Next.js",
  "react-router": "React Router",
  remix: "Remix",
  astro: "Astro",
  cra: "Create React App",
  webpack: "webpack",
  html: "HTML and CSS",
};

/** What the project is made with: `["Vite", "React", "Tailwind"]`. */
function stackOf(root: string): string[] {
  let pkg: { dependencies?: object; devDependencies?: object } = {};
  try {
    pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as typeof pkg;
  } catch {
    // an HTML project has none
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  return [FRAMEWORKS[projectFramework(root)], "react" in deps && "React", "tailwindcss" in deps && "Tailwind"].filter((x) => typeof x === "string");
}

/** Ask the project's own daemon, which runs in another process. */
async function ask<T>(launcher: LauncherContext, root: string, route: string, body: unknown): Promise<T> {
  const session = launcher.sessions.list().find((s) => s.root === root);
  if (!session) throw new OpenError(409, "This project isn't open.");
  const res = await fetch(new URL(route, session.editorUrl), {
    method: "POST",
    headers: { "content-type": "application/json", [TOKEN_HEADER]: readServerInfo(root)?.token ?? "" },
    body: JSON.stringify(body),
  });
  const reply = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !reply) throw new OpenError(res.status, reply?.error ?? "The project didn't answer. Try again.");
  return reply;
}

export const routes: LauncherRoute[] = [
  {
    method: "GET",
    path: "/api/launcher/home",
    async handle({ url, launcher }) {
      const prs = url.searchParams.get("prs") === "1";
      const projects = await Promise.all(
        listRecents(recentsFile(launcher)).map((r) =>
          projectOf(launcher, r, prs).catch(() => ({ ...r, running: false, branch: null, picture: null, designs: [] })),
        ),
      );
      return { body: { projects } };
    },
  },
  {
    method: "GET",
    path: "/api/launcher/home/picture",
    async handle({ url, res }) {
      const root = folder(url.searchParams.get("path"));
      const slug = url.searchParams.get("slug");
      const at = slug === ORIGINAL_APP ? root : (await listDesigns(root)).find((s) => s.design!.slug === slug)?.root;
      const picture = at ? pictureOf(at) : null;
      if (!picture) throw new OpenError(404, "There is no picture of this yet.");
      res.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=31536000" });
      res.end(readFileSync(picture.file));
    },
  },
  {
    method: "GET",
    path: "/api/launcher/home/pages",
    handle({ url }) {
      const root = folder(url.searchParams.get("path"));
      return { body: { stack: stackOf(root), pages: discoverRoutes(root).routes.map(({ path, dynamic }) => ({ path, dynamic })) } };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/home/design",
    async handle({ json, launcher }) {
      const body = (await json()) as { path?: unknown; slug?: unknown; tab?: unknown } | null;
      const root = folder(body?.path);
      let slug = body?.slug;
      if (slug === undefined) {
        const names = new Set((await listDesigns(root)).map((s) => s.name));
        let name = "New design";
        for (let n = 2; names.has(name); n++) name = `New design ${n}`;
        slug = (await ask<{ design: { slug: string } }>(launcher, root, "/api/designs", { name })).design.slug;
      }
      await ask(launcher, root, "/api/designs/open", { slug, ...(body?.tab === undefined ? {} : { tab: body.tab }) });
      return { body: { slug } };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/home/design/delete",
    async handle({ json, launcher }) {
      const body = (await json()) as { path?: unknown; slug?: unknown; stop?: unknown } | null;
      const root = folder(body?.path);
      const design = (await listDesigns(root)).find((s) => s.design!.slug === body?.slug);
      if (!design) throw new OpenError(404, "This design isn't here any more.");
      // An open project may be running the design.
      if (launcher.sessions.list().some((s) => s.root === root))
        await ask(launcher, root, "/api/designs/delete", { slug: design.design!.slug, stop: body?.stop === true });
      else {
        await removeDesign(root, design);
        new Thread(root).deleteChatsOf(design.id);
      }
      return { body: { ok: true } };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/home/tabs",
    async handle({ json, launcher }) {
      const paths = ((await json()) as { paths?: unknown } | null)?.paths;
      if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) throw new OpenError(400, 'Send the open projects as "paths": ["/full/path"].');
      setTabs(launcher, paths);
      return { body: { ok: true } };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/home/close",
    async handle({ json, launcher }) {
      const body = (await json()) as { path?: unknown; stop?: unknown } | null;
      const root = body?.path;
      // Not `folder()`: an app whose folder has changed since it was opened still has to close.
      if (typeof root !== "string" || !path.isAbsolute(root)) throw new OpenError(400, 'Send the project folder as "path": "/full/path".');
      const session = launcher.sessions.list().find((s) => s.root === root);
      if (session && body?.stop !== true && (await agentWorking(session.editorUrl))) throw new OpenError(409, "Claude is still working in this project.");
      await closeProject(launcher, root);
      return { body: { ok: true } };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/home/trash",
    async handle({ json, launcher }) {
      const root = folder(((await json()) as { path?: unknown } | null)?.path);
      const file = recentsFile(launcher);
      // Only what Home shows can be asked for here.
      if (!listRecents(file).some((p) => p.path === root)) throw new OpenError(404, "This project isn't on Home.");
      await closeProject(launcher, root);
      await moveToTrash(root);
      removeRecent(file, root);
      return { body: { ok: true } };
    },
  },
];
