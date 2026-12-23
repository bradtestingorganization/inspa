/**
 * Prototype screens at handoff (#437): links between prototypes, and promotion of a
 * prototype (a one-take screen draft, `inspa/drafts/<slug>/A.tsx` (#28), committed with the
 * project and served at the hidden dev route `/__inspa/proto/<slug>`) to a real page file in
 * the handoff branch.
 *
 * - {@link promotionTarget} picks where a promoted page goes, from the repo's conventions:
 *   the folder the app's pages already live in (`src/pages`, `src/routes`, `app/` /
 *   `src/app` for Next's App Router) and its file naming (PascalCase or kebab-case).
 *   The handoff sheet shows the choice and the designer can change it.
 * - {@link promotePrototypeSource} rewrites the module for its new location: relative
 *   imports are re-pointed so they still reach the same app files, and links to other
 *   prototype screens (`/__inspa/proto/<other>`) become the other page's real route
 *   when that one is promoted too.
 * - {@link promotePrototypesInTree} builds the branch tree: the drafts folder (`inspa/drafts/**`,
 *   screens, proposals, intent and shots) is put back as the base has it, since hand-offs leave the
 *   session's draft changes out unless promoted, and each promoted screen is written at its target.
 *   Drafts are committed with the project, so the ones already in the base stay on the branch.
 *   It uses a temporary index only: no checkout, no working-tree writes.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, type Dirent } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { discoverComponents, discoverTokens, loadConfig, type DesignSystemComponent, type InspaConfig } from "./context.js";
import { DRAFT_FIRST_TAKE, DRAFT_INTENT_FILE, DRAFTS_PATH, isDraftName, screenDraftFile } from "./design-workspace.js";
import { PICKED_MIX, pickedTake, readIntent, type IntentRecord, type IntentTake } from "./draft-intent.js";
import { recordDraftStage } from "./draft-record.js";
import { repoPaths } from "./edit/git.js";
import { discoverRoutes } from "./routes.js";
import { addRouteDeclaration, checkRoutePath, repointRouteDeclaration, RouteWireError, type RouteWireReason } from "./route-wire.js";
import { screenScope } from "./screen-scope.js";
import { clipText, safeText } from "./pr-body.js";
import { checkDiff, type Finding } from "./guardrails/offSystem.js";

/** The hidden dev route prefix the Vite plugin serves prototypes at. */
export const PROTO_ROUTE = "/__inspa/proto";

export interface PrototypePromotion {
  slug: string;
  /** Root-relative page file the prototype becomes in the branch. */
  file: string;
  /** The page's route in the app, e.g. `/billing-overview`. */
  route: string;
}

export interface PromotedPrototype extends PrototypePromotion {
  /** Root-relative prototype file it was made from. */
  from: string;
  /** Prototype links (`/__inspa/proto/<slug>`) left as they were because that prototype isn't promoted. */
  unresolvedLinks: string[];
}

/** A promotion that can't be done (the session handoff rethrows it as a `HandoffError`). */
export class PrototypePromotionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrototypePromotionError";
  }
}

/** `billing-overview` → `BillingOverview`. */
export function pascalCase(slug: string): string {
  return slug
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("");
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** A Next.js app: a `next.config.*` at the root, or `next` in its package.json. */
function isNextApp(root: string): boolean {
  if (["js", "mjs", "cjs", "ts"].some((ext) => existsSync(path.join(root, `next.config.${ext}`)))) return true;
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    return !!(pkg.dependencies?.next ?? pkg.devDependencies?.next);
  } catch {
    return false;
  }
}

const hasFile = (dir: string, stem: string) => ["tsx", "jsx", "ts", "js"].some((ext) => existsSync(path.join(dir, `${stem}.${ext}`)));

/** The TanStack Router file-routes folder (`src/routes` or `app/routes` with a `__root.*`), or null. */
export function tanstackRoutesDir(root: string): string | null {
  for (const dir of ["src/routes", "app/routes"]) if (hasFile(path.join(root, dir), "__root")) return dir;
  return null;
}

/** React Router 7 framework mode's route config (`app/routes.ts`, importing a React Router route helper), root-relative, or null. */
function reactRouterConfig(root: string): string | null {
  for (const ext of ["ts", "tsx", "js", "jsx", "mts", "mjs"]) {
    const rel = `app/routes.${ext}`;
    const abs = path.join(root, rel);
    if (
      existsSync(abs) &&
      /from\s+["'](?:@react-router\/(?:dev\/routes|fs-routes)|react-router-auto-routes|remix-flat-routes)["']/.test(readFileSync(abs, "utf8"))
    )
      return rel;
  }
  return null;
}

/** The folder a React Router 7 framework app keeps its route modules in (`app/routes`), or null. */
export function reactRouterRoutesDir(root: string): string | null {
  return reactRouterConfig(root) ? "app/routes" : null;
}

/**
 * A React Router 7 app whose routes come from its files (#1736): `app/routes.ts` builds them with `flatRoutes()`
 * (`@react-router/fs-routes`), `autoRoutes()` (`react-router-auto-routes`) or remix-flat-routes, so a page file in
 * `app/routes/` is the route and no router file changes.
 */
export function reactRouterFileRoutes(root: string): boolean {
  const rel = reactRouterConfig(root);
  if (!rel) return false;
  return /from\s+["'](?:@react-router\/fs-routes|react-router-auto-routes|remix-flat-routes)["']/.test(readFileSync(path.join(root, rel), "utf8"));
}

/** The route file of the page at `at`, in an app whose routes are its files. */
export function routeFileOf(root: string, at: string): string | undefined {
  const page = at.split(/[?#]/)[0]!;
  const files = discoverRoutes(root).routes.filter((r) => r.source === "file");
  const like = (p: string) => new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:[^/]+/g, "[^/]+")}$`).test(page);
  return (files.find((r) => r.path === page) ?? files.find((r) => like(r.path)))?.file;
}

/** The groups and pathless layouts page `file` is in, under the routes folder `dir`: `_app/`, `(shop)/`, `_app.`. */
function layoutPrefix(dir: string, file: string | null | undefined): string {
  if (!file?.startsWith(`${dir}/`)) return "";
  const parts = file.slice(dir.length + 1).split(/([/.])/);
  let out = "";
  for (let i = 0; i + 1 < parts.length && /^(?:_(?!_|index\b).+|\((?!\.).+\))$/.test(parts[i]!); i += 2) out += parts[i]! + parts[i + 1]!;
  return out;
}

/**
 * Where prototype `slug` goes when it's promoted, following the repo's conventions:
 *
 * - Next.js App Router (`app/` or `src/app/` with a `page.*`): `<app>/<slug>/page.tsx`.
 * - Next.js Pages Router (a Next app with `pages/` or `src/pages/`): `<pages>/<slug>.tsx`, the route's own
 *   lower-case name, since Next serves a page at its file name (SR-10).
 * - TanStack Router file routes (`src/routes/__root.*`): `src/routes/<slug>.tsx`; its code gets
 *   `createFileRoute` (see {@link fileRoutedPage}).
 * - React Router 7 framework mode (`app/routes.ts` from `@react-router/dev/routes`): `app/routes/<slug>.tsx`.
 * - A pages folder (`src/pages`, `src/routes`, `pages`): `<dir>/<Name>.tsx`, named like the
 *   files already there (PascalCase unless they are kebab/lower case).
 * - Otherwise: `src/pages/<PascalName>.tsx` (or `pages/` when there is no `src/`).
 *
 * A file router's page goes inside the layout that `near` (a route file) is in, else the home page's: the same groups
 * (`(shop)`) and pathless layouts (`_app`), so it has the app's header and menu. Null: in no layout.
 *
 * The route is `/<slug>`.
 */
export function promotionTarget(root: string, slug: string, near?: string | null): PrototypePromotion {
  const route = `/${slug}`;
  const inLayout = (dir: string) => layoutPrefix(dir, near === undefined ? routeFileOf(root, "/") : near);
  for (const app of ["src/app", "app"]) {
    const abs = path.join(root, app);
    if (isDir(abs) && readdirSync(abs).some((n) => /^(?:page|layout)\.(?:tsx|jsx|ts|js)$/.test(n))) {
      return { slug, file: `${app}/${inLayout(app)}${slug}/page.tsx`, route };
    }
  }
  if (isNextApp(root)) {
    // Next prefers a root `pages/` over `src/pages/`.
    for (const dir of ["pages", "src/pages"]) if (isDir(path.join(root, dir))) return { slug, file: `${dir}/${slug}.tsx`, route };
  }
  const tanstack = tanstackRoutesDir(root);
  // The entry added to a route tree by hand is a child of the root.
  if (tanstack) return { slug, file: `${tanstack}/${regeneratesRouteTree(root) ? inLayout(tanstack) : ""}${slug}.tsx`, route };
  // React Router 7 framework mode (#1736): route modules live in `app/routes/`, lower case like the route.
  const rr7 = reactRouterRoutesDir(root);
  if (rr7) return { slug, file: `${rr7}/${reactRouterFileRoutes(root) ? inLayout(rr7) : ""}${slug}.tsx`, route };
  for (const dir of ["src/pages", "src/routes", "pages"]) {
    const abs = path.join(root, dir);
    if (!isDir(abs)) continue;
    const files = readdirSync(abs).filter((n) => /\.(?:tsx|jsx)$/.test(n) && !/\.(?:test|spec|stories)\./.test(n));
    const kebab = files.length > 0 && files.filter((n) => /^[a-z]/.test(n)).length > files.length / 2;
    return {
      slug,
      file: `${dir}/${kebab ? slug : pascalCase(slug)}.tsx`,
      route,
    };
  }
  const base = isDir(path.join(root, "src")) ? "src/pages" : "pages";
  return { slug, file: `${base}/${pascalCase(slug)}.tsx`, route };
}

/** A route file's TanStack route export. */
const ROUTE_EXPORT = /\bexport\s+const\s+Route\s*=/;

/**
 * TanStack Router file routes serve a file only through its `export const Route = createFileRoute(...)`: wrap a page
 * module that has none, using its default export as the route's component (a default-exported function becomes a
 * plain function, so the route file exports only `Route`). Code that already has a `Route` export is left as it is.
 * Throws a {@link PrototypePromotionError} when there's no default export to route.
 */
export function withFileRoute(code: string, route: string): string {
  if (ROUTE_EXPORT.test(code)) return code;
  let out = code;
  let component: string | undefined;
  const fn = /^export\s+default\s+function\s*([A-Za-z_$][\w$]*)?\s*\(/m.exec(out);
  if (fn) {
    component = fn[1] ?? "RoutePage";
    out = out.slice(0, fn.index) + `function ${component}(` + out.slice(fn.index + fn[0].length);
  } else {
    const named =
      /^export\s+default\s+([A-Za-z_$][\w$]*)\s*;?[ \t]*\n?/m.exec(out) ?? /^export\s*\{\s*([A-Za-z_$][\w$]*)\s+as\s+default\s*\}\s*;?[^\n]*\n?/m.exec(out);
    if (named) {
      component = named[1]!;
      out = out.slice(0, named.index) + out.slice(named.index + named[0].length);
    }
  }
  if (!component) throw new PrototypePromotionError(`This screen has no default export to serve at ${route}, so it can't be a TanStack route`);
  const tanstackImport = /^import\s*\{([^}]*)\}\s*from\s*["']@tanstack\/react-router["'];?/m.exec(out);
  if (tanstackImport) {
    if (!/\bcreateFileRoute\b/.test(tanstackImport[1]!)) out = out.replace(tanstackImport[0], tanstackImport[0].replace("{", "{ createFileRoute,"));
  } else out = `import { createFileRoute } from "@tanstack/react-router";\n${out}`;
  return `${out.replace(/\n*$/, "\n")}\nexport const Route = createFileRoute(${JSON.stringify(route)})({ component: ${component} });\n`;
}

/** A TanStack setup that regenerates `routeTree.gen.ts` by itself: the router plugin in the Vite config, or a `tsr.config.json`. */
function regeneratesRouteTree(root: string): boolean {
  if (existsSync(path.join(root, "tsr.config.json"))) return true;
  for (const ext of ["ts", "mts", "js", "mjs", "cjs"]) {
    const f = path.join(root, `vite.config.${ext}`);
    if (existsSync(f) && /@tanstack\/router-plugin|@tanstack\/router-vite-plugin|@tanstack\/react-start/.test(readFileSync(f, "utf8"))) return true;
  }
  return false;
}

/**
 * The route tree with route file `file` (at `route`) added, for a TanStack app whose `routeTree.gen.ts` nothing
 * regenerates (no router plugin): its import, its `.update(...)` and its place in the root's children, in the
 * tree's own one-line shape. Undefined when the tree needs no change (the plugin writes it, or it has the file
 * already). Throws a {@link PrototypePromotionError} when the tree can't be read, rather than guessing.
 */
export function routeTreeWithFile(root: string, routesDir: string, file: string, route: string): { file: string; data: string } | undefined {
  if (regeneratesRouteTree(root)) return undefined;
  const treeRel = `${path.posix.dirname(routesDir)}/routeTree.gen.ts`;
  const treeAbs = path.join(root, treeRel);
  const refuse = (why: string) => new PrototypePromotionError(`This app's TanStack route tree ${why}, so ${route} wasn't made a route`);
  if (!existsSync(treeAbs)) throw refuse(`(${treeRel}) isn't there and no router plugin writes it`);
  const tree = readFileSync(treeAbs, "utf8");
  const stem = path.posix.relative(routesDir, file).replace(/\.(?:tsx|jsx|ts|js)$/, "");
  const imports = [...tree.matchAll(/^import \{ Route as (\w+)RouteImport \} from (["'])\.\/[^"']*?\/?([^"'/]+?)(\.js)?\2;?$/gm)];
  if (imports.some((m) => m[3] === stem)) return undefined;
  const updates = [...tree.matchAll(/^const (\w+)Route = \1RouteImport\.update\(.*\);?$/gm)];
  const children = /(_addFileChildren\(\{)([^}]*)(\}\))/.exec(tree);
  const sample = updates.find((u) => u[0].includes("getParentRoute: () => rootRouteImport"));
  const lastImport = imports.at(-1);
  if (!lastImport || !sample || !children) throw refuse("isn't in a shape inspa can add to");
  const name = /^[A-Z]/.test(pascalCase(stem)) ? pascalCase(stem) : `R${pascalCase(stem)}`;
  if (new RegExp(`\\b${name}Route(?:Import)?\\b`).test(tree)) throw refuse(`already has a ${name} route`);
  const quote = lastImport[2]!;
  const importLine = `import { Route as ${name}RouteImport } from ${quote}./${path.posix.relative(path.posix.dirname(treeRel), file).replace(/\.(?:tsx|jsx|ts|js)$/, "")}${lastImport[4] ?? ""}${quote};`;
  const sampleName = sample[1]!;
  const updateLine = sample[0]
    .replace(`const ${sampleName}Route = ${sampleName}RouteImport`, `const ${name}Route = ${name}RouteImport`)
    .replace(/id: (["'])[^"']*\1/, `id: ${JSON.stringify(route)}`)
    .replace(/path: (["'])[^"']*\1/, `path: ${JSON.stringify(route)}`);
  let out = tree.replace(lastImport[0], `${lastImport[0]}\n${importLine}`);
  const lastUpdate = updates.at(-1)![0];
  out = out.replace(lastUpdate, `${lastUpdate}\n${updateLine}`);
  out = out.replace(
    /(_addFileChildren\(\{)([^}]*)(\}\))/,
    (_m, a: string, list: string, b: string) => `${a}${list.replace(/\s*$/, "")}, ${name}Route${/\s$/.test(list) ? " " : ""}${b}`,
  );
  return { file: treeRel, data: out };
}

/**
 * The page code and any other file a promoted page at `file` (served at `route`) needs so the app's router serves
 * it (SR-10): on TanStack file routes, its `createFileRoute` export ({@link withFileRoute}) and, when nothing
 * regenerates the route tree, the tree's new entry ({@link routeTreeWithFile}). Other routers: the code as it is.
 */
export function fileRoutedPage(root: string, file: string, route: string, code: string): { code: string; also: Array<{ file: string; data: string }> } {
  const routesDir = tanstackRoutesDir(root);
  if (!routesDir || !file.startsWith(`${routesDir}/`)) return { code, also: [] };
  // A route file is named with the layouts it is in, which its address leaves out.
  const id = `/${path.posix
    .relative(routesDir, file)
    .replace(/\.[^.]+$/, "")
    .replace(/\./g, "/")}`;
  const routed = withFileRoute(code, id);
  const tree = routeTreeWithFile(root, routesDir, file, route);
  return { code: routed, also: tree ? [tree] : [] };
}

/**
 * SR-8: the screen an explore draft is made beside, with the page file that draws it (SR-1's route → page, through
 * {@link screenScope}) when the client named none, so Make it real can put a pick back onto that page. A screen with
 * no page of its own (a links-only router, a placeholder screen) keeps no file. A file already named is kept as it is.
 */
export function withOriginPage<P extends { route: string; file?: string }>(root: string, parent: P | null | undefined): P | null | undefined {
  if (!parent || parent.file) return parent;
  const file = screenScope(root, { route: parent.route })?.page.file;
  return file ? { ...parent, file } : parent;
}

/** A root-relative page path a promotion may use: inside the root, a `.tsx`/`.jsx` file, never in `.inspa/` or `inspa/drafts/`. */
export function validPromotionFile(file: string): boolean {
  if (typeof file !== "string" || !/\.(?:tsx|jsx)$/.test(file)) return false;
  if (file.startsWith("/") || file.includes("\\") || /^[a-zA-Z]:/.test(file)) return false;
  const norm = path.posix.normalize(file);
  if (norm !== file || norm.startsWith("../") || norm === ".." || norm.startsWith(".inspa/") || norm.startsWith(`${DRAFTS_PATH}/`) || norm.startsWith(".git/"))
    return false;
  return norm.split("/").every((seg) => seg && seg !== "." && seg !== "..");
}

/** A route a promotion may use: `/` followed by path segments, no query or hash. */
export function validPromotionRoute(route: string): boolean {
  return typeof route === "string" && /^\/[A-Za-z0-9\-._~/:]*$/.test(route) && !route.startsWith(PROTO_ROUTE) && !route.includes("//");
}

function relativeSpecifier(fromDir: string, target: string): string {
  let rel = path.posix.relative(fromDir, target);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

/**
 * The prototype module rewritten for its promoted location: relative imports re-pointed
 * from `from` to `to` (both root-relative), prototype links replaced by the routes in
 * `routes` (slug → route). Links to slugs not in `routes` are left and reported.
 */
export function promotePrototypeSource(
  code: string,
  from: string,
  to: string,
  routes: ReadonlyMap<string, string>,
): { code: string; unresolvedLinks: string[] } {
  const fromDir = path.posix.dirname(from);
  const toDir = path.posix.dirname(to);
  const reImport = (spec: string) => (spec.startsWith("./") || spec.startsWith("../") ? relativeSpecifier(toDir, path.posix.join(fromDir, spec)) : spec);
  let out = code
    // import x from "…" / export … from "…" / import "…"
    .replace(/(\b(?:from|import)\s*)(["'])([^"'\n]+)\2/g, (_m, pre: string, q: string, spec: string) => `${pre}${q}${reImport(spec)}${q}`)
    // import("…")
    .replace(/(\bimport\(\s*)(["'])([^"'\n]+)\2/g, (_m, pre: string, q: string, spec: string) => `${pre}${q}${reImport(spec)}${q}`);
  // The seed's header comment says it's a dev-only prototype; it isn't any more.
  out = out.replace(
    /^\/\/ Prototype screen made with Inspa\.[^\n]*\n(?:\/\/ Build the page from[^\n]*\n)?/,
    "// Page made with Inspa (promoted from a prototype screen).\n",
  );
  const unresolved = new Set<string>();
  const link = new RegExp(`${PROTO_ROUTE.replace(/[/.]/g, "\\$&")}/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)(?![a-z0-9-])`, "g");
  out = out.replace(link, (m, slug: string) => {
    const route = routes.get(slug);
    if (route) return route;
    unresolved.add(slug);
    return m;
  });
  return { code: out, unresolvedLinks: [...unresolved].sort() };
}

function git(cwd: string, args: string[], env?: Record<string, string>, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      {
        cwd,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, ...env },
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) reject(new PrototypePromotionError(`git ${args.join(" ")} failed: ${(stderr || error.message).trim()}`));
        else resolve(stdout);
      },
    );
    if (input !== undefined) {
      child.stdin?.end(input);
    }
  });
}

/**
 * `tree` (a tree of the repo `root` is in) with `root`'s drafts folder `inspa/drafts/` (#28) put
 * back exactly as it is in `base` (the hand-off's base commit or tree), plus each `promote`d
 * prototype written at its target with {@link promotePrototypeSource}. Drafts are committed with
 * the project, so the base's drafts stay on the branch untouched; only the session's own draft
 * changes (new, edited or deleted drafts) are left out. Returns the new tree and what was promoted.
 * Throws {@link PrototypePromotionError} when a promoted prototype isn't in `tree`
 * or its target is already a file there.
 */
export async function promotePrototypesInTree(
  root: string,
  tree: string,
  base: string,
  promote: readonly PrototypePromotion[],
  opts: { skipMissing?: boolean } = {},
): Promise<{ tree: string; promoted: PromotedPrototype[] }> {
  // Every git call runs at the top level with full paths, so a project in a subfolder of its repo works too.
  const { top, prefix } = await repoPaths(root);
  // The session's draft changes are left out of a branch: screens unless promoted (below), and component
  // proposals (./proposals.ts) always, since Promote already wrote the promoted ones into the app.
  const draftsDir = `${prefix}${DRAFTS_PATH}`;
  const subtree = async (t: string) => (await git(top, ["ls-tree", "--full-tree", t, "--", draftsDir])).trim();
  if (promote.length === 0 && (await subtree(tree)) === (await subtree(base))) return { tree, promoted: [] };
  const listed = (await git(top, ["ls-tree", "-r", "-z", "--full-tree", "--name-only", tree, "--", draftsDir])).split("\0").filter(Boolean);
  const baseDrafts = await git(top, ["ls-tree", "-r", "-z", "--full-tree", base, "--", draftsDir]);
  const routes = new Map(promote.map((p) => [p.slug, p.route]));
  const dir = await mkdtemp(path.join(tmpdir(), "inspa-promote-"));
  const env = { GIT_INDEX_FILE: path.join(dir, "index") };
  try {
    await git(top, ["read-tree", tree], env);
    // Not `git rm --cached`: it refuses files that differ from the checked-out commit, as every new prototype does.
    if (listed.length) await git(top, ["update-index", "--force-remove", "-z", "--stdin"], env, `${listed.join("\0")}\0`);
    if (baseDrafts) await git(top, ["update-index", "-z", "--index-info"], env, baseDrafts);
    const promoted: PromotedPrototype[] = [];
    for (const p of promote) {
      if (!isDraftName(p.slug)) throw new PrototypePromotionError(`"${p.slug}" isn't a prototype name.`);
      if (!validPromotionFile(p.file)) throw new PrototypePromotionError(`"${p.file}" isn't a page file path in this project.`);
      if (!validPromotionRoute(p.route)) throw new PrototypePromotionError(`"${p.route}" isn't a route (like /billing).`);
      const from = screenDraftFile(p.slug);
      if (!listed.includes(`${prefix}${from}`)) {
        if (opts.skipMissing) continue; // an earlier step, before the prototype was made
        throw new PrototypePromotionError(`Prototype "${p.slug}" isn't part of the handed-off steps.`);
      }
      const target = `${prefix}${p.file}`;
      const exists = (await git(top, ["ls-files", "-z", "--", target], env)).split("\0").filter(Boolean);
      if (exists.length) throw new PrototypePromotionError(`${p.file} already exists; pick another place for "${p.slug}".`);
      const code = await git(top, ["cat-file", "blob", `${tree}:${prefix}${from}`]);
      const next = promotePrototypeSource(code, from, p.file, routes);
      const blob = (await git(top, ["hash-object", "-w", "--stdin"], undefined, next.code)).trim();
      await git(top, ["update-index", "--add", "--cacheinfo", `100644,${blob},${target}`], env);
      promoted.push({ ...p, from, unresolvedLinks: next.unresolvedLinks });
    }
    const written = (await git(top, ["write-tree"], env)).trim();
    // Each promoted screen's intent record (#564) moves up to `proposal`; recording never fails the hand-off.
    for (const p of promoted) {
      try {
        recordDraftStage(root, p.slug, "proposal");
      } catch (e) {
        console.warn(`inspa: could not update ${DRAFTS_PATH}/${p.slug}/intent.md: ${(e as Error).message}`);
      }
    }
    return { tree: written, promoted };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Longest `## Asked` quoted in a hand-off's intent section (#564); the record itself keeps it whole. */
export const MAX_INTENT_ASKED_CHARS = 500;
/** Longest take summary, note, reference or token line in that section. */
const MAX_INTENT_ITEM_CHARS = 200;

/**
 * The hand-off PR body's intent section (#564, master doc › MODE-Drafts › the ladder: "the draft's intent record
 * goes into the PR summary"): for each draft in `names` that has an `intent.md`, what was asked, by whom, the
 * picked take and why, the other takes and their verdicts, the references and the proposed tokens. Markdown
 * lines, every piece of designer text made safe with {@link safeText} and clipped; `[]` when none has a record.
 * Reading only, and it never throws: a record that can't be read is left out.
 *
 * The pick is read from the take notes (`picked, <why>`) as well as the status, because promoting moves the
 * status on to `proposal`.
 */
export function handoffIntentSection(root: string, names: readonly string[]): string[] {
  const one = (text: string, max: number) => safeText(clipText(text.replace(/\s+/g, " ").trim(), max));
  const blocks: string[] = [];
  for (const name of [...new Set(names)]) {
    let record: IntentRecord | undefined;
    try {
      record = isDraftName(name) ? readIntent(root, name) : undefined;
    } catch {
      record = undefined;
    }
    if (!record) continue;
    const letter = pickedTake(record) ?? record.takes.find((t) => t.note !== undefined && /^picked\b/i.test(t.note))?.letter;
    const take = (t: IntentTake) => `${t.letter}, ${one(t.summary, MAX_INTENT_ITEM_CHARS)}` + (t.note ? ` (${one(t.note, MAX_INTENT_ITEM_CHARS)})` : "");
    const lines = [`### \`${name}\``, ""];
    if (record.asked?.trim()) lines.push(`- **Asked:** “${one(record.asked, MAX_INTENT_ASKED_CHARS)}”`);
    if (record.by?.trim()) lines.push(`- **By:** ${one(record.by, MAX_INTENT_ITEM_CHARS)}`);
    const picked = record.takes.find((t) => t.letter === letter);
    if (picked) lines.push(`- **Picked:** ${take(picked)}`);
    else if (record.status === PICKED_MIX) lines.push("- **Picked:** a mix of the takes");
    const others = record.takes.filter((t) => t !== picked);
    if (others.length) lines.push(`- **${picked ? "Other takes" : "Takes"}:** ${others.map(take).join("; ")}`);
    if (record.criteria?.length) lines.push(`- **Judged on:** ${record.criteria.map((c) => one(c, MAX_INTENT_ITEM_CHARS)).join(", ")}`);
    if (record.references.length) lines.push(`- **References:** ${record.references.map((r) => one(r, MAX_INTENT_ITEM_CHARS)).join(", ")}`);
    if (record.offSystem.length)
      lines.push(
        `- **Proposed tokens:** ${record.offSystem.map((o) => one(`${o.token}: ${o.value}${o.note ? ` (${o.note})` : ""}`, MAX_INTENT_ITEM_CHARS)).join("; ")}`,
      );
    if (lines.length === 2) lines.push("- _The record says nothing yet about how it came to be._");
    blocks.push(...lines, "");
  }
  if (!blocks.length) return [];
  return [
    "## Why these pages look this way",
    "",
    `From each promoted draft's intent record (\`${DRAFTS_PATH}/<name>/${DRAFT_INTENT_FILE}\`). The draft folder stays in the project, marked handed-off.`,
    "",
    ...blocks,
  ];
}

/**
 * Mark each draft a hand-off carried as `handed-off` in its `intent.md` (#564; master doc › MODE-Drafts: "the draft
 * folder is marked handed-off, not deleted"). Call it once the hand-off was delivered, never before: a hand-off
 * that failed leaves the drafts where they were. Never throws: a record that can't be written is logged and the
 * others are still marked. Returns the names that were marked.
 */
export function recordDraftsHandedOff(root: string, names: readonly string[]): string[] {
  const marked: string[] = [];
  for (const name of [...new Set(names)]) {
    try {
      recordDraftStage(root, name, "handed-off");
      marked.push(name);
    } catch (e) {
      console.warn(`inspa: could not update ${DRAFTS_PATH}/${name}/${DRAFT_INTENT_FILE}: ${(e as Error).message}`);
    }
  }
  return marked;
}

/** A component proposal's sidecar (./proposals.ts): a draft folder that has one is a proposal, not a screen. */
const SIDECAR = /^[A-Z][A-Za-z0-9]*\.json$/;

/**
 * Slugs of the prototype screens in the working tree, sorted: draft folders `inspa/drafts/<slug>/`
 * with an `A.tsx` and no component proposal sidecar (`<Name>.json`). The same rule as the Vite
 * plugin's `listPrototypes`, which serves them.
 */
export function screenDraftSlugs(root: string): string[] {
  let dirs: Dirent[];
  try {
    dirs = readdirSync(path.join(root, DRAFTS_PATH), { withFileTypes: true });
  } catch {
    return [];
  }
  return dirs
    .filter((d) => d.isDirectory() && isDraftName(d.name))
    .map((d) => d.name)
    .filter((slug) => {
      let names: string[];
      try {
        names = readdirSync(path.join(root, DRAFTS_PATH, slug));
      } catch {
        return false;
      }
      return names.includes(DRAFT_FIRST_TAKE) && !names.some((n) => SIDECAR.test(n));
    })
    .sort();
}

/** Root-relative prototype files in the working tree (`inspa/drafts/<slug>/A.tsx`), as `{ slug, file, target }`. */
export function prototypePromotions(root: string): Array<{ slug: string; file: string; target: PrototypePromotion }> {
  return screenDraftSlugs(root).map((slug) => ({
    slug,
    file: screenDraftFile(slug),
    target: promotionTarget(root, slug),
  }));
}

/** A prototype link's href: `/__inspa/proto/<slug>`. */
export function prototypeHref(slug: string): string {
  return `${PROTO_ROUTE}/${slug}`;
}

/**
 * The inspa starter kit an explore project falls back to (#448): tokens, a Button and a Card. Its files are the
 * launcher's `kit` starter (`packages/cli/src/launcher/starter.ts`); callers resolve the id there, core keeps no copy.
 */
export const EXPLORE_STARTER_KIT = "kit";

/**
 * What an explore project starts from (#448, master doc › PF-Explore, P0-12): the repo's design system, before any
 * route exists for the new product area.
 *
 * - `source: "repo"`: the repo has a component library (at least one shared component, `discoverComponents`), so
 *   `components` and `tokens` are the repo's.
 * - `source: "starter"`: the repo has no components, so the explore project uses the inspa starter kit
 *   ({@link EXPLORE_STARTER_KIT}); `tokens` still lists any tokens the repo has.
 */
export interface ExploreDesignSystem {
  source: "repo" | "starter";
  /** Set when `source` is `"starter"`. */
  starterKit?: typeof EXPLORE_STARTER_KIT;
  components: DesignSystemComponent[];
  /** Token names and base values, as the repo declares them (relative POSIX `file`). */
  tokens: Array<{ name: string; value: string; file: string }>;
}

/**
 * Reads the design system an explore project starts from (#448). Read-only: it writes nothing to the working tree,
 * the index or any ref, so starting an explore project never shows in `git status` (master doc › E15, FR-19). It
 * needs no routes: it never looks at the app's pages.
 */
export function exploreDesignSystem(root: string, config: InspaConfig = loadConfig(root)): ExploreDesignSystem {
  const components = discoverComponents(root, config);
  const tokens = discoverTokens(root, config).tokens.map((t) => ({
    name: t.name,
    value: t.value,
    file: t.file,
  }));
  if (components.length > 0) return { source: "repo", components, tokens };
  return {
    source: "starter",
    starterKit: EXPLORE_STARTER_KIT,
    components,
    tokens,
  };
}

/**
 * Screens are routes, SR-6 (#1142; master doc › PM-Specs-SR, Terms › Make it real): the route a new screen proposes
 * from its name, `Pricing` → `/pricing`, `New screen` → `/new-screen`. Empty when the name has no letters or digits.
 */
export function proposedRoute(name: string): string {
  const slug = String(name ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return slug ? `/${slug}` : "";
}

/** Why Make it real couldn't make a page: a route-wire refusal (SR-5), or `taken` (the page file is there already). */
export type DraftPageReason = RouteWireReason | "taken";

export class DraftPageError extends Error {
  constructor(
    message: string,
    readonly reason: DraftPageReason,
  ) {
    super(message);
    this.name = "DraftPageError";
  }
}

export interface DraftPageInput {
  /** The screen's name as the designer typed it ("Pricing"): the page's title and component name. */
  name: string;
  /** Its route; {@link proposedRoute} of the name when left out. */
  route?: string;
  /** A screen draft (`inspa/drafts/<draft>/A.tsx`) whose code becomes the page; a titled placeholder page without one. */
  draft?: string;
  /** The draft's take whose code it is; its first when left out. */
  take?: string;
  /** A route file whose layout the new page goes in; the home page's when left out, null for no layout ({@link promotionTarget}). */
  near?: string | null;
  /** The draft's links to other prototype screens, by slug: the routes those have in the app. */
  routes?: ReadonlyMap<string, string>;
  /**
   * Make it a page (#1462; SR-3's "no page of its own yet" card): the route is declared already but draws no page of
   * its own, so its declaration is pointed at the new page instead of a route being added. Needs `route`.
   */
  existing?: boolean;
}

export interface DraftPage {
  route: string;
  /** The page file, root-relative, at {@link promotionTarget}. */
  file: string;
  /** The component the router renders (the page's default export). */
  component: string;
  /** What kind of router the app has (SR-1's `discoverRoutes`). */
  router: string;
  /** The router file the route was added to; unset for a file router, where the page file is the route. */
  routerFile?: string;
  /** Root-relative files written: the page, and the router file when one changed. */
  files: string[];
}

/** The placeholder page for a screen with nothing drawn in code yet: its title in a `<main>`, a default export. */
export function draftPageSource(component: string, title: string): string {
  const text = title.replace(/[{}<>]/g, "").trim() || component;
  return [
    `// Page made with Inspa (Make it real on the ${text} screen).`,
    `export default function ${component}() {`,
    "  return (",
    "    <main>",
    `      <h1>${text}</h1>`,
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n");
}

/** Whether a new page's route can be written here: the app has a router Inspa edits, not pages switched by hand. */
export const takesNewPages = (root: string): boolean => reactRouterFileRoutes(root) || !["links", "none"].includes(discoverRoutes(root).router);

/**
 * Make it real on a new screen (SR-6): writes its page at {@link promotionTarget} (the draft's code re-pointed for
 * its new place, or a placeholder titled with the name) and wires its route with SR-5's `addRouteDeclaration`. Both
 * or neither: when the route can't be added (no router config inspa can read, a duplicate, several router files),
 * the page file and any folder made for it are removed again and the refusal is thrown as a {@link DraftPageError}
 * with the route-wire reason. The caller records the writes as one session step, so one Undo takes back both.
 * With `existing` (Make it a page, #1462) the route is one the app declares already with no page of its own: its
 * declaration is pointed at the new page (`repointRouteDeclaration`) instead, refusing `not-found` / `has-page`.
 */
export function makeDraftPage(root: string, input: DraftPageInput): DraftPage {
  const name = String(input.name ?? "").trim();
  const route = input.route?.trim() || proposedRoute(name);
  if (!route) throw new DraftPageError("Name the screen first: its route comes from its name", "invalid");
  if (input.existing && !input.route?.trim()) throw new DraftPageError("Say which route gets the page, e.g. /settings", "invalid");
  try {
    checkRoutePath(route);
  } catch (e) {
    if (e instanceof RouteWireError) throw new DraftPageError(e.message, e.reason);
    throw e;
  }
  if (!validPromotionRoute(route) || /[:*]/.test(route)) throw new DraftPageError(`Not a route for a new page: ${JSON.stringify(route)}`, "invalid");
  const last = route.split("/").filter(Boolean).pop() ?? "";
  const slug = proposedRoute(last).slice(1) || proposedRoute(name).slice(1) || "home";
  const { file } = promotionTarget(root, slug, input.near);
  const named = pascalCase(slug);
  const component = /^[A-Z]/.test(named) ? named : `Page${named}`;
  const abs = path.join(root, file);
  if (existsSync(abs)) throw new DraftPageError(`${file} already exists, so the page wasn't made`, "taken");
  // A React Router 7 app routed by its files: the page file is the route, so no router file is read or changed.
  const fileRouted = !input.existing && reactRouterFileRoutes(root);
  // Asked before the page is written: a new pages folder can make a hand-rolled app look like a file router.
  const router = fileRouted ? "file-routes" : discoverRoutes(root).router;
  if (router === "links" || router === "none")
    throw new DraftPageError("This app's routes aren't in a file inspa can edit, so the page wasn't made", "no-router");

  let code = draftPageSource(component, name || titleOfSlug(slug));
  if (input.draft !== undefined) {
    if (!isDraftName(input.draft)) throw new DraftPageError(`Not a draft name: ${JSON.stringify(input.draft)}`, "invalid");
    const from = input.take ? `${DRAFTS_PATH}/${input.draft}/${input.take}.tsx` : screenDraftFile(input.draft);
    const src = path.join(root, from);
    if (existsSync(src)) code = promotePrototypeSource(readFileSync(src, "utf8"), from, file, input.routes ?? new Map()).code;
  }
  // TanStack file routes (#1736): the page serves only through its `createFileRoute` export, and a route tree that
  // no plugin regenerates gets its entry. Asked before anything is written, so a refusal leaves the tree as it was.
  let routed: ReturnType<typeof fileRoutedPage>;
  try {
    routed = fileRoutedPage(root, file, route, code);
  } catch (e) {
    if (e instanceof PrototypePromotionError) throw new DraftPageError(e.message, "unsupported");
    throw e;
  }
  code = routed.code;
  const also = routed.also;

  // The first folder this write makes, so a refusal takes it away again.
  let made: string | undefined;
  for (let dir = path.dirname(abs); dir.startsWith(root) && dir !== root && !existsSync(dir); dir = path.dirname(dir)) made = dir;
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, code);
  const restore: Array<{ abs: string; data: string }> = [];
  try {
    for (const a of also) {
      const at = path.join(root, a.file);
      restore.push({ abs: at, data: readFileSync(at, "utf8") });
      writeFileSync(at, a.data);
    }
    const wired = fileRouted
      ? { router, changed: false, file: undefined }
      : (input.existing ? repointRouteDeclaration : addRouteDeclaration)(root, route, file, component);
    const routerFiles = wired.changed && wired.file ? [wired.file] : also.map((a) => a.file);
    return {
      route,
      file,
      component,
      router: wired.router,
      ...(wired.file ? { routerFile: wired.file } : also[0] ? { routerFile: also[0].file } : {}),
      files: [file, ...routerFiles.filter((f) => f !== file)],
    };
  } catch (e) {
    for (const r of restore) writeFileSync(r.abs, r.data);
    rmSync(abs, { force: true });
    if (made) rmSync(made, { recursive: true, force: true });
    if (e instanceof RouteWireError) throw new DraftPageError(e.message, e.reason);
    throw e;
  }
}

/** `new-screen` → `New screen`. */
function titleOfSlug(slug: string): string {
  const words = slug.replace(/-+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Page";
}

// ---- A state's branch of a page (DX-11, #1539) ----------------------------------------------------------------------

/**
 * Where a page draws frame state `state` (E04 FR-3): the arm of the conditional that tests it, as `[start, end)`
 * offsets into `source`, or undefined when nothing in the page tests that state by name (a data-only state). The
 * tests read are `<x> === "state"` (or `'state'`, `==`) followed by `?` or `&&`; the arm runs from just after the `?`
 * or `&&` to the ternary's `:`, or to where the enclosing bracket closes, at the same depth. Strings, template
 * literals and comments are skipped while scanning. Of several tests of the state (a subtitle's text, then the
 * card's body), the first whose arm draws JSX wins; else the first. `subject` is the plain name tested
 * (`state` in `state === "empty"`), a page prop a render can set.
 */
export function stateBranchOf(source: string, state: string): { start: number; end: number; subject?: string } | undefined {
  const esc = state.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tests = new RegExp(`([A-Za-z_$][\\w$]*)?\\s*([!=])==?\\s*(["'])${esc}\\3\\s*(\\?|&&)`, "g");
  let first: { start: number; end: number; subject?: string } | undefined;
  for (const test of source.matchAll(tests)) {
    if (test[2] === "!") continue;
    const start = test.index + test[0].length;
    const end = armEnd(source, start);
    if (end === undefined) continue;
    const subject = test[1] && source[test.index - 1] !== "." ? test[1] : undefined;
    const arm = { start, end, ...(subject ? { subject } : {}) };
    if (/<[A-Za-z]/.test(source.slice(start, end))) return arm;
    first ??= arm;
  }
  return first;
}

/** Where a conditional's arm that starts at `start` ends: the ternary's `:`, or the enclosing bracket's close. */
function armEnd(source: string, start: number): number | undefined {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const c = source[i]!;
    // A quote in JSX text ("Don't") is not a string: only one that follows an operator or bracket opens one.
    if ((c === '"' || c === "'" || c === "`") && (c === '"' || /[=(,:?[{+&|!]\s*$/.test(source.slice(Math.max(0, i - 40), i)))) {
      const close = source.indexOf(c, i + 1);
      if (close < 0) return undefined;
      i = close;
      continue;
    }
    if (c === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i);
      i = nl < 0 ? source.length : nl;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2);
      if (close < 0) return undefined;
      i = close + 1;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return i;
      depth--;
    } else if (c === ":" && depth === 0) return i;
  }
  return undefined;
}

/**
 * DX-11 (#1539): `page` with only its `state` branch taken from `take` (a take explored from the page pinned to that
 * state). Every other byte of `page` stays as it is. Undefined when either file has no branch for the state.
 */
export function withStateBranch(page: string, take: string, state: string): string | undefined {
  const mine = stateBranchOf(page, state);
  const theirs = stateBranchOf(take, state);
  if (!mine || !theirs) return undefined;
  return page.slice(0, mine.start) + take.slice(theirs.start, theirs.end) + page.slice(mine.end);
}

/**
 * C07 (#1452): Make it real in an HTML/CSS project, where pages are `.html` files next to each other (`index.html`,
 * `pricing.html`, or under `pages/`). The page folder is where the project's other pages live: `pages/` when the pages
 * are there, else the project folder.
 */
function htmlPages(root: string): string[] {
  const at = (dir: string) => {
    try {
      return readdirSync(path.join(root, dir))
        .filter((f) => /\.html?$/i.test(f))
        .map((f) => (dir ? `${dir}/${f}` : f));
    } catch {
      return [];
    }
  };
  // A page is a whole document; a partial (`components/site-header.html`) has no `<html>`.
  return [...at(""), ...at("pages")]
    .filter((f) => {
      try {
        return /<html[\s>]/i.test(readFileSync(path.join(root, f), "utf8"));
      } catch {
        return false;
      }
    })
    .sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)));
}

/** Where an HTML/CSS project's new page `slug` goes: `<slug>.html` beside its other pages; its route is the file (`/pricing.html`). */
export function htmlPromotionTarget(root: string, slug: string): PrototypePromotion {
  const pages = htmlPages(root);
  const inPages = pages.length > 0 && pages.every((f) => f.startsWith("pages/"));
  const file = `${inPages ? "pages/" : ""}${slug}.html`;
  return { slug, file, route: `/${file}` };
}

/** A root-relative page path an HTML promotion may use: like {@link validPromotionFile}, but an `.html` file. */
export function validHtmlPromotionFile(file: string): boolean {
  if (typeof file !== "string" || !/\.html$/.test(file)) return false;
  return validPromotionFile(file.replace(/\.html$/, ".tsx"));
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The body's top-level shared sections of a page: `<html-include …>` lines and whole `<header>`/`<nav>`/`<footer>` blocks, as written. */
function bodySections(html: string): { before: string[]; after: string[] } {
  const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? "";
  const main = /<main[\s>]/i.exec(body);
  const parts = (text: string) => {
    const out: string[] = [];
    const re = /<html-include\b[^>]*>\s*<\/html-include>|<(header|nav|footer)\b[\s\S]*?<\/\1>/gi;
    for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[0]);
    return out;
  };
  if (!main) return { before: parts(body), after: [] };
  const end = body.search(/<\/main>/i);
  return {
    before: parts(body.slice(0, main.index)),
    after: end < 0 ? [] : parts(body.slice(end)),
  };
}

/**
 * The new page's HTML, made from a sibling page (`index.html` first): its `<head>` (the project's stylesheets and
 * scripts) with the title in the siblings' pattern (`Pricing · Site`), the sections every page shares around `<main>`
 * (header and footer includes, or the markup itself), and a titled `<main>` in place of the sibling's content.
 */
export function htmlPageSource(root: string, title: string, pages: readonly string[] = htmlPages(root), file?: string): string {
  const text = escapeHtml(title.trim() || "Page");
  const read = (f: string) => {
    try {
      return readFileSync(path.join(root, f), "utf8");
    } catch {
      return "";
    }
  };
  const docs = pages.map(read).filter(Boolean);
  const base = docs[0];
  if (!base) {
    return `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${text}</title>\n  </head>\n  <body>\n    <main>\n      <h1>${text}</h1>\n    </main>\n  </body>\n</html>\n`;
  }
  // Shared: in every page (with one page, all of it).
  const all = docs.map(bodySections);
  const shared = (pick: (s: { before: string[]; after: string[] }) => string[]) => pick(all[0]!).filter((part) => all.every((s) => pick(s).includes(part)));
  const before = shared((s) => s.before);
  const after = shared((s) => s.after);
  // The sibling's title pattern: `Home · Site` → `Pricing · Site`.
  const suffix =
    docs
      .map((d) => /<title[^>]*>([\s\S]*?)<\/title>/i.exec(d)?.[1]?.trim() ?? "")
      .map((t) => /\s[·|\-–—]\s.+$/.exec(t)?.[0])
      .find(Boolean) ?? "";
  const head = (/<head[^>]*>[\s\S]*?<\/head>/i.exec(base)?.[0] ?? '<head>\n    <meta charset="UTF-8" />\n  </head>').replace(
    /<title[^>]*>[\s\S]*?<\/title>/i,
    `<title>${text}${suffix}</title>`,
  );
  // Assets are linked relative to the sibling; a page in another folder would need them re-pointed.
  const fromDir = file ? path.posix.dirname(file) : ".";
  const baseDir = path.posix.dirname(pages[0]!);
  const repoint = (html: string) =>
    fromDir === baseDir
      ? html
      : html.replace(
          /\b(href|src)="([^":#?/][^":]*)"/g,
          (all, attr: string, url: string) => `${attr}="${relativeSpecifier(fromDir, path.posix.join(baseDir, url)).replace(/^\.\//, "")}"`,
        );
  const htmlTag = /<html[^>]*>/i.exec(base)?.[0] ?? '<html lang="en">';
  const mainClass = /<main(\s[^>]*)?>/i.exec(base)?.[1] ?? "";
  const lines = [
    "<!doctype html>",
    htmlTag,
    `  ${repoint(head)}`,
    "  <body>",
    ...before.map((p) => `    ${repoint(p)}`),
    `    <main${mainClass}>`,
    `      <h1>${text}</h1>`,
    "    </main>",
    ...after.map((p) => `    ${repoint(p)}`),
    "  </body>",
    "</html>",
    "",
  ];
  return lines.join("\n");
}

/** The files that hold an HTML/CSS project's menu: the `<nav>` partial in `components/` when there is one, else each page with a `<nav>`. */
function menuFiles(root: string, pages: readonly string[]): string[] {
  const hasNav = (f: string) => {
    try {
      return /<nav[\s>][\s\S]*?<a\b[\s\S]*?<\/nav>/i.test(readFileSync(path.join(root, f), "utf8"));
    } catch {
      return false;
    }
  };
  let partials: string[] = [];
  try {
    partials = readdirSync(path.join(root, "components"))
      .filter((f) => /\.html?$/i.test(f))
      .map((f) => `components/${f}`)
      .filter(hasNav);
  } catch {
    /* no partials */
  }
  return partials.length ? partials : pages.filter(hasNav);
}

/**
 * "Add to the menu" (C07, #1452): a link to the new page after the last link of every menu the pages share (the
 * `<nav>` partial once, or each page's own `<nav>`). A menu that links the page already is left alone, and nothing
 * else on a page changes. Returns the files it changed.
 */
export function addHtmlMenuLink(root: string, file: string, label: string, pages: readonly string[] = htmlPages(root)): string[] {
  const changed: string[] = [];
  for (const f of menuFiles(root, pages)) {
    const abs = path.join(root, f);
    const text = readFileSync(abs, "utf8");
    const href = relativeSpecifier(path.posix.dirname(f.startsWith("components/") ? (pages[0] ?? f) : f), file).replace(/^\.\//, "");
    const next = text.replace(/(<nav[\s>][\s\S]*?)(<a\b[^>]*>[^<]*<\/a>)(\s*)(<\/nav>)/i, (all, open: string, last: string, gap: string, close: string) => {
      if (all.includes(`href="${href}"`)) return all;
      // The last link and its indentation: the new one goes on its own line under it.
      const before = open + last;
      const indent = /\n([ \t]*)<a\b[^\n]*$/.exec(before)?.[1];
      const link = `<a href="${href}">${escapeHtml(label.trim() || href)}</a>`;
      return indent !== undefined ? `${before}\n${indent}${link}${gap}${close}` : `${before} ${link}${gap}${close}`;
    });
    if (next !== text) {
      writeFileSync(abs, next);
      changed.push(f);
    }
  }
  return changed;
}

export interface HtmlPageInput extends DraftPageInput {
  /** Also add a link to the page to the menu the pages share ({@link addHtmlMenuLink}), in the same step. */
  menu?: boolean;
}

/**
 * Make it real on a new screen in an HTML/CSS project (C07, #1452): writes `<slug>.html` at {@link htmlPromotionTarget},
 * made by {@link htmlPageSource} from the project's own pages, and, with `menu`, adds it to the shared menu. The route
 * is the page file (`/pricing.html`), as the project's server and Screens list it; the slug is the route's last
 * segment (`/pricing` and `/pricing.html` both give `pricing.html`). Nothing else on any page changes.
 */
export function makeHtmlPage(root: string, input: HtmlPageInput): DraftPage {
  // Make it a page (#1462) repoints a router's declaration; an HTML/CSS project's pages are its files, with no router.
  if (input.existing) throw new DraftPageError("This project has no router to point at a new page: each page here is its own file", "no-router");
  const name = String(input.name ?? "").trim();
  const asked = input.route?.trim() || proposedRoute(name);
  if (!asked) throw new DraftPageError("Name the screen first: its page comes from its name", "invalid");
  const last = (asked.split("/").filter(Boolean).pop() ?? "").replace(/\.html?$/i, "");
  const slug = proposedRoute(last).slice(1) || proposedRoute(name).slice(1);
  if (!slug || slug === "index") throw new DraftPageError(`Not a page name for a new page: ${JSON.stringify(asked)}`, "invalid");
  const pages = htmlPages(root);
  const target = htmlPromotionTarget(root, slug);
  if (!validHtmlPromotionFile(target.file)) throw new DraftPageError(`Not a page file: ${JSON.stringify(target.file)}`, "invalid");
  const abs = path.join(root, target.file);
  if (existsSync(abs)) throw new DraftPageError(`There is a ${titleOfSlug(slug)} page already, so a new one wasn't made`, "taken");
  const title = name || titleOfSlug(slug);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, htmlPageSource(root, title, pages, target.file));
  const menu = input.menu ? addHtmlMenuLink(root, target.file, title, pages) : [];
  return {
    route: target.route,
    file: target.file,
    component: pascalCase(slug) || "Page",
    router: "file-routes",
    files: [target.file, ...menu],
  };
}

// ---- HTML takes (DX-14, C07, #1601) ---------------------------------------

/** A take of an HTML page or shared section in an explore draft: `A.html`, `B.html` ... beside its record. */
export const HTML_TAKE_FILE = /^([A-Z])\.html$/;

/** What an HTML take replaces on Make it real: a whole page, or a shared section's partial and the pages that include it. */
export interface HtmlTakeTarget {
  kind: "page" | "section";
  /** The root-relative file a picked take is written over: `index.html`, `components/site-header.html`. */
  file: string;
  /** The page's file or the section's tag name (`site-header`). */
  name: string;
  /** The pages the take shows on: the page itself, or every page that includes the section. */
  pages: string[];
}

const safeHtmlFile = (file: unknown): file is string =>
  typeof file === "string" &&
  /\.html?$/i.test(file) &&
  !file.includes("\\") &&
  !file.includes("\0") &&
  !file.startsWith("/") &&
  path.posix.normalize(file) === file &&
  file.split("/").every((s) => s && s !== "." && s !== ".." && !s.startsWith("."));

/** The `<html-include src>` files a page pulls in, resolved from the page's folder, root-relative. */
function htmlIncludes(root: string, page: string): string[] {
  let html: string;
  try {
    html = readFileSync(path.join(root, page), "utf8");
  } catch {
    return [];
  }
  const out: string[] = [];
  const re = /<html-include\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const src = m[1]!.replace(/^\.\//, "");
    if (/^[a-z]+:|^\/\//i.test(src)) continue;
    out.push(src.startsWith("/") ? src.slice(1) : path.posix.join(path.posix.dirname(page), src));
  }
  return out;
}

/**
 * Where an HTML take lands (DX-14): `file` is a page (`index.html`) or a shared section's partial
 * (`components/site-header.html`, wherever the project keeps them; C07 draws `sections/`). A section's `pages` are the
 * pages that include it, so its take previews on all of them ("3 pages"). Undefined for a file that isn't a project
 * HTML file.
 */
export function htmlTakeTarget(root: string, file: string): HtmlTakeTarget | undefined {
  if (!safeHtmlFile(file) || !existsSync(path.join(root, file))) return undefined;
  const pages = htmlPages(root);
  if (pages.includes(file)) return { kind: "page", file, name: file, pages: [file] };
  const using = pages.filter((p) => htmlIncludes(root, p).includes(file));
  return { kind: "section", file, name: path.posix.basename(file).replace(/\.html?$/i, ""), pages: using };
}

/**
 * The CSS an HTML take writes, as one stylesheet the token check reads: its `<style>` blocks, then each inline
 * `style="…"` as a rule of its own line. Line numbers are the stylesheet's, not the take's.
 */
export function htmlTakeCss(html: string): string {
  const parts: string[] = [];
  const blocks = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  for (let m = blocks.exec(html); m; m = blocks.exec(html)) parts.push(m[1]!.trim());
  const attrs = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  for (let m = attrs.exec(html); m; m = attrs.exec(html)) {
    const decl = (m[1] ?? m[2] ?? "")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();
    if (decl) parts.push(`.inline { ${decl.endsWith(";") ? decl : `${decl};`} }`);
  }
  return parts.join("\n");
}

/**
 * The off-token values an HTML take adds (DX-14, as for TSX takes): its CSS ({@link htmlTakeCss}) checked against the
 * project's tokens (every `:root` variable in its stylesheets), only what the file it replaces didn't already have.
 */
export function htmlTakeOffToken(root: string, take: string, before?: string): Finding[] {
  const tokens = discoverTokens(root, loadConfig(root)).tokens;
  return checkDiff({
    before: before === undefined ? {} : { "take.css": htmlTakeCss(before) },
    after: { "take.css": htmlTakeCss(take) },
    tokens,
  });
}

/**
 * Page `page` as it looks with HTML take `take` in place of `target` (DX-14), for previewing a take where it shows:
 * a page take is the page itself; a section take is put inline where the page includes the section (each
 * `<html-include>` of its partial), its `{{name}}` placeholders filled from that include's `data-name` the way the
 * project's `include.js` fills them (text only, escaped; a missing one is empty). Undefined when the page doesn't
 * show the target.
 */
export function htmlTakePreview(root: string, page: string, target: HtmlTakeTarget, take: string): string | undefined {
  if (!target.pages.includes(page)) return undefined;
  if (target.kind === "page") return take;
  let html: string;
  try {
    html = readFileSync(path.join(root, page), "utf8");
  } catch {
    return undefined;
  }
  const dir = path.posix.dirname(page);
  const re = /<html-include\b([^>]*)>\s*<\/html-include>/gi;
  return html.replace(re, (whole, attrs: string) => {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]?.replace(/^\.\//, "");
    if (!src) return whole;
    const file = src.startsWith("/") ? src.slice(1) : path.posix.join(dir, src);
    if (file !== target.file) return whole;
    const values = new Map<string, string>();
    for (const m of attrs.matchAll(/\sdata-([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi))
      values.set(
        m[1]!,
        (m[2] ?? m[3] ?? "")
          // The attribute's value as the browser reads it, then escaped as include.js does.
          .replace(/&(lt|gt|quot|#39|amp);/g, (_e, n: string) => ({ lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&" })[n]!)
          .replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!),
      );
    const filled = take.trim().replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_m, key: string) => values.get(key) ?? "");
    return `<div data-inspa-take="${target.name}" style="display: contents">${filled}</div>`;
  });
}

/** The query of an HTML take's preview page (DX-14): `/<page>?inspa-take=<copy>/<L>.html&inspa-take-of=<file>`. */
export const HTML_TAKE_PARAM = "inspa-take";
export const HTML_TAKE_OF_PARAM = "inspa-take-of";
/** A take in an explore draft's git-ignored copy (`.inspa/explore/<session>--<id>--<version>/B.html`), nothing else. */
const HTML_TAKE_COPY = /^\.inspa\/explore\/[A-Za-z0-9][\w.-]*\/[A-Z]\.html$/;

/** The page a route names in an HTML project: `/` → `index.html`, `/story.html` → `story.html`, `/docs/` → `docs/index.html`. */
function htmlPageOfRoute(route: string | undefined): string | undefined {
  if (!route?.startsWith("/")) return undefined;
  const rel = route.slice(1).split(/[?#]/)[0]!;
  return !rel || rel.endsWith("/") ? `${rel}index.html` : rel;
}

/**
 * Where an explore frame previews HTML take `take` (`B`) of `target` (DX-14), as an app page path: the page the take
 * was asked from when it shows the target, else the first page that does. `copy` is the draft's git-ignored copy
 * folder. The static server answers it with {@link htmlTakePage}. Undefined when no page shows the target.
 */
export function htmlTakePageUrl(copy: string, take: string, target: HtmlTakeTarget, route?: string): string | undefined {
  const asked = htmlPageOfRoute(route);
  const page = asked && target.pages.includes(asked) ? asked : target.pages[0];
  if (!page) return undefined;
  const query = new URLSearchParams({ [HTML_TAKE_PARAM]: `${copy}/${take}.html`, [HTML_TAKE_OF_PARAM]: target.file });
  return `/${page.split("/").map(encodeURIComponent).join("/")}?${query}`;
}

/**
 * The static server's answer to a page asked with {@link htmlTakePageUrl}'s query (DX-14): page `page` with the take in
 * place of its target ({@link htmlTakePreview}). Only a take in an explore copy under `.inspa/explore/` is read, and
 * only a project HTML file is a target. Undefined when the query is anything else or the page doesn't show the target.
 */
export function htmlTakePage(root: string, page: string, query: URLSearchParams): string | undefined {
  const take = query.get(HTML_TAKE_PARAM) ?? "";
  if (!HTML_TAKE_COPY.test(take)) return undefined;
  const target = htmlTakeTarget(root, query.get(HTML_TAKE_OF_PARAM) ?? "");
  if (!target) return undefined;
  let html: string;
  try {
    html = readFileSync(path.join(root, ...take.split("/")), "utf8");
  } catch {
    return undefined;
  }
  return htmlTakePreview(root, page, target, html);
}
