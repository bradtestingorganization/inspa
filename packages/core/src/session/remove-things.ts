/**
 * Taking away a page, a prototype or a component of the project, and what to say before. The caller records each as one
 * step, so Undo brings it back. Nothing is guessed: what can't be taken out cleanly is refused in plain words, unchanged.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { walkProjectFiles } from "../context.js";
import { draftImportResolver } from "../draft-imports.js";
import { partsOf, readPrototypeDoc } from "../draft-prototype.js";
import { DRAFTS_PATH } from "../design-workspace.js";
import { libraryParts } from "../library.js";
import { screenDraftSlugs } from "../prototypes.js";
import { removeRouteDeclaration, RouteWireError } from "../route-wire.js";
import { extractLinks, type AppRoute, type RouteDiscovery } from "../routes.js";
import { discoveredScreens, routeMatches, screenScope } from "../screen-scope.js";

/** It can't be taken away; the message says why. */
export class RemoveError extends Error {
  override name = "RemoveError";
}

const SOURCE = /\.(?:tsx|jsx|ts|js|mts|mjs)$/;
const CODE = /\.(?:tsx|jsx|ts|js|mts|mjs|html?)$/;
const TEST = /(?:\.test|\.spec|\.stories)\.[^.]+$/;

const read = (root: string, file: string): string => {
  try {
    return readFileSync(path.join(root, file), "utf8");
  } catch {
    return "";
  }
};

const files = (root: string, kind: RegExp): string[] =>
  walkProjectFiles(root)
    .map((f) => path.relative(root, f).split(path.sep).join("/"))
    .filter((f) => kind.test(f) && !TEST.test(f) && !f.startsWith(`${DRAFTS_PATH}/`) && !f.startsWith(".inspa/"));

/** Is `file` imported anywhere but in `but`? */
function importedBy(root: string, file: string, but: readonly string[]): string[] {
  const resolve = draftImportResolver(root);
  const bare = (p: string) => p.replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");
  const want = bare(path.join(path.resolve(root), file));
  const stem = path.posix.basename(bare(file));
  return files(root, SOURCE).filter((f) => {
    if (f === file || but.includes(f)) return false;
    const text = read(root, f);
    if (!text.includes(stem) || /routeTree\.gen\./.test(f)) return false;
    return [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].some((m) => {
      const to = resolve(m[1]!, path.dirname(path.join(path.resolve(root), f)));
      return !!to && bare(to) === want;
    });
  });
}

/** What goes with a page, and what still points at it. */
export interface PageRemoval {
  /** The file its code is in. */
  file: string;
  /** The other pages whose own code links to it. */
  links: string[];
  /** Something several pages share, a menu say, links to it. */
  menu: boolean;
}

function pageRoute(found: RouteDiscovery, asked: string): AppRoute {
  const at = asked.split(/[?#]/)[0]!.replace(/(.)\/+$/, "$1");
  const route = found.routes.find((r) => r.path === at) ?? found.routes.find((r) => r.source !== "link" && routeMatches(r.path, at));
  if (!route) throw new RemoveError("This page isn't in the app any more.");
  if (route.path === "/") throw new RemoveError("This is the first page people see, so the app needs it. You can take it off the canvas instead.");
  if (route.source === "link")
    throw new RemoveError("This page is written together with other parts of the app, so it can't be deleted on its own. Ask for it in the chat.");
  return route;
}

/** What {@link removePage} would do. Only reads. */
export function planPageRemoval(root: string, asked: string, found: RouteDiscovery): PageRemoval {
  const route = pageRoute(found, asked);
  // A page wrapped in something else (`<Suspense>`) isn't followed to its file: what is taken out is in the router's.
  const file = route.source === "file" ? route.file : (route.page?.file ?? route.file);
  const under = found.routes.filter((r) => r !== route && r.path.startsWith(`${route.path}/`));
  if (route.source === "file" && under.length && /<Outlet\b/.test(read(root, file)))
    throw new RemoveError(`The pages under ${route.path} are drawn inside this one. Delete those first.`);
  const pointing = files(root, CODE).filter((f) => {
    if (f === file || /routeTree\.gen\./.test(f)) return false;
    const text = read(root, f);
    if (!text.includes(path.posix.basename(route.path))) return false;
    if (/\.html?$/.test(f)) return [...text.matchAll(/\bhref\s*=\s*["']([^"'#?]+)/gi)].some((m) => htmlRoute(f, m[1]!) === file);
    return extractLinks(text, f).some((l) => l.path === route.path || (route.dynamic && routeMatches(route.path, l.path)));
  });
  const own = new Map<string, string>();
  for (const { route: r } of pointing.length ? discoveredScreens(found) : []) {
    if (r === route) continue;
    for (const f of [...(r.source === "file" ? [r.file] : []), ...(screenScope(root, { route: r.path }, found)?.own ?? [])]) own.set(f, r.path);
  }
  return {
    file,
    links: [...new Set(pointing.flatMap((f) => own.get(f) ?? []))].sort(),
    menu: pointing.some((f) => !own.has(f)),
  };
}

/** The HTML file a link in `from` opens. */
function htmlRoute(from: string, href: string): string {
  if (/^[a-z]+:/i.test(href)) return "";
  const at = path.posix.normalize(href.startsWith("/") ? href.slice(1) : path.posix.join(path.posix.dirname(from), href));
  return /\.html?$/.test(at) ? at : at.endsWith("/") ? `${at}index.html` : `${at}.html`;
}

/**
 * Deletes the page at `route` in this folder: its route, and its file when nothing else uses it. Links to it stay.
 * TanStack's own list of routes is written by the running app, so it is waited for; when it doesn't follow, all is put back.
 */
export async function removePage(root: string, asked: string, found: RouteDiscovery, waitMs = 6000): Promise<string[]> {
  const route = pageRoute(found, asked);
  let { file } = planPageRemoval(root, asked, found);
  const changed: string[] = [];
  if (route.source === "router") {
    try {
      const { file: router, lazy } = removeRouteDeclaration(root, route.path);
      changed.push(router);
      const to = lazy && file === router ? draftImportResolver(root)(lazy, path.dirname(path.join(path.resolve(root), router))) : undefined;
      const page =
        to &&
        [to, ...[".tsx", ".jsx", ".ts", ".js"].flatMap((e) => [to.replace(/\.js$/, "") + e, path.join(to, `index${e}`)])].find(
          (p) => SOURCE.test(p) && existsSync(p),
        );
      if (page) file = path.relative(path.resolve(root), page).split(path.sep).join("/");
    } catch (e) {
      if (e instanceof RouteWireError) throw new RemoveError("Its address is set up in a way Inspa can't change by itself. Ask for it in the chat.");
      throw e;
    }
  }
  if (importedBy(root, file, []).length) return changed;
  // A page drawn in the router's own file has no file of its own.
  if (changed.includes(file)) return changed;
  const abs = path.join(root, file);
  const was = readFileSync(abs);
  const tree = files(root, /routeTree\.gen\.[jt]s$/)[0];
  const treeWas = tree ? read(root, tree) : "";
  const here = tree ? `./${path.posix.relative(path.posix.dirname(tree), file).replace(/\.[^.]+$/, "")}` : "";
  const listed = () => new RegExp(`["']${here.replace(/[.*+?^${}()|[\]\\$]/g, "\\$&")}(?:\\.js)?["']`).test(read(root, tree!));
  const waits = !!tree && listed();
  rmSync(abs);
  if (!tree || !waits) return [...changed, file];
  for (let t = 0; t < waitMs && listed(); t += 100) await new Promise((r) => setTimeout(r, 100));
  if (listed()) {
    writeFileSync(abs, was);
    writeFileSync(path.join(root, tree), treeWas);
    throw new RemoveError("The app has to be running to delete this page. Start it, then try again.");
  }
  return [...changed, file, tree];
}

/** Deletes a prototype with the screens that are only its own. The app's pages in its steps stay. */
export function removePrototype(root: string, slug: string): string[] {
  const all = screenDraftSlugs(root);
  if (!all.includes(slug)) throw new RemoveError("This prototype isn't here any more.");
  const docs = new Map(all.flatMap((s) => [[s, readPrototypeDoc(root, s)] as const]).filter((x): x is readonly [string, NonNullable<(typeof x)[1]>] => !!x[1]));
  const mine = docs.get(slug);
  docs.delete(slug);
  const others = partsOf(docs);
  const gone = [slug, ...(mine ? partsOf(new Map([[slug, mine]])) : [])].filter((s) => s === slug || !others.has(s));
  for (const s of gone) rmSync(path.join(root, DRAFTS_PATH, s), { recursive: true, force: true });
  return gone.map((s) => `${DRAFTS_PATH}/${s}`);
}

/** Deletes one of the project's own components, which nothing may use. */
export function removeComponent(root: string, id: string): string[] {
  const part = libraryParts(root).find((p) => p.id === id);
  if (!part) throw new RemoveError("This component isn't in the app any more.");
  if (part.from) throw new RemoveError(`${part.name} comes from a package, so there is no file of it to delete.`);
  const by = importedBy(root, part.file, []).length;
  if (part.uses || by)
    throw new RemoveError(
      part.uses
        ? `${part.name} is used in ${part.uses} ${part.uses === 1 ? "place" : "places"}. Take it out of there first.`
        : `Other parts of the app are built with ${part.name}, so it has to stay.`,
    );
  if (!existsSync(path.join(root, part.file))) throw new RemoveError("This component isn't in the app any more.");
  rmSync(path.join(root, part.file));
  return [part.file];
}
