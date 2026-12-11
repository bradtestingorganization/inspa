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
import { addRouteDeclaration, checkRoutePath, RouteWireError, type RouteWireReason } from "./route-wire.js";
import { screenScope } from "./screen-scope.js";
import { clipText, safeText } from "./pr-body.js";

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

/**
 * Where prototype `slug` goes when it's promoted, following the repo's conventions:
 *
 * - Next.js App Router (`app/` or `src/app/` with a `page.*`): `<app>/<slug>/page.tsx`.
 * - Next.js Pages Router (a Next app with `pages/` or `src/pages/`): `<pages>/<slug>.tsx`, the route's own
 *   lower-case name, since Next serves a page at its file name (SR-10).
 * - TanStack Router file routes (`src/routes/__root.*`): `src/routes/<slug>.tsx`; its code gets
 *   `createFileRoute` (see {@link fileRoutedPage}).
 * - A pages folder (`src/pages`, `src/routes`, `pages`): `<dir>/<Name>.tsx`, named like the
 *   files already there (PascalCase unless they are kebab/lower case).
 * - Otherwise: `src/pages/<PascalName>.tsx` (or `pages/` when there is no `src/`).
 *
 * The route is `/<slug>`.
 */
export function promotionTarget(root: string, slug: string): PrototypePromotion {
  const route = `/${slug}`;
  for (const app of ["src/app", "app"]) {
    const abs = path.join(root, app);
    if (isDir(abs) && readdirSync(abs).some((n) => /^page\.(?:tsx|jsx|ts|js)$/.test(n))) {
      return { slug, file: `${app}/${slug}/page.tsx`, route };
    }
  }
  if (isNextApp(root)) {
    // Next prefers a root `pages/` over `src/pages/`.
    for (const dir of ["pages", "src/pages"]) if (isDir(path.join(root, dir))) return { slug, file: `${dir}/${slug}.tsx`, route };
  }
  const tanstack = tanstackRoutesDir(root);
  if (tanstack) return { slug, file: `${tanstack}/${slug}.tsx`, route };
  for (const dir of ["src/pages", "src/routes", "pages"]) {
    const abs = path.join(root, dir);
    if (!isDir(abs)) continue;
    const files = readdirSync(abs).filter((n) => /\.(?:tsx|jsx)$/.test(n) && !/\.(?:test|spec|stories)\./.test(n));
    const kebab = files.length > 0 && files.filter((n) => /^[a-z]/.test(n)).length > files.length / 2;
    return { slug, file: `${dir}/${kebab ? slug : pascalCase(slug)}.tsx`, route };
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
  const routed = withFileRoute(code, route);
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
    const child = execFile("git", args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env }, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new PrototypePromotionError(`git ${args.join(" ")} failed: ${(stderr || error.message).trim()}`));
      else resolve(stdout);
    });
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
    if (listed.length) await git(top, ["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", draftsDir], env);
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
  return screenDraftSlugs(root).map((slug) => ({ slug, file: screenDraftFile(slug), target: promotionTarget(root, slug) }));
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
  const tokens = discoverTokens(root, config).tokens.map((t) => ({ name: t.name, value: t.value, file: t.file }));
  if (components.length > 0) return { source: "repo", components, tokens };
  return { source: "starter", starterKit: EXPLORE_STARTER_KIT, components, tokens };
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

/**
 * Make it real on a new screen (SR-6): writes its page at {@link promotionTarget} (the draft's code re-pointed for
 * its new place, or a placeholder titled with the name) and wires its route with SR-5's `addRouteDeclaration`. Both
 * or neither: when the route can't be added (no router config inspa can read, a duplicate, several router files),
 * the page file and any folder made for it are removed again and the refusal is thrown as a {@link DraftPageError}
 * with the route-wire reason. The caller records the writes as one session step, so one Undo takes back both.
 */
export function makeDraftPage(root: string, input: DraftPageInput): DraftPage {
  const name = String(input.name ?? "").trim();
  const route = input.route?.trim() || proposedRoute(name);
  if (!route) throw new DraftPageError("Name the screen first: its route comes from its name", "invalid");
  try {
    checkRoutePath(route);
  } catch (e) {
    if (e instanceof RouteWireError) throw new DraftPageError(e.message, e.reason);
    throw e;
  }
  if (!validPromotionRoute(route) || /[:*]/.test(route)) throw new DraftPageError(`Not a route for a new page: ${JSON.stringify(route)}`, "invalid");
  const last = route.split("/").filter(Boolean).pop() ?? "";
  const slug = proposedRoute(last).slice(1) || proposedRoute(name).slice(1) || "home";
  const target = promotionTarget(root, slug);
  const file = target.file;
  const named = pascalCase(slug);
  const component = /^[A-Z]/.test(named) ? named : `Page${named}`;
  const abs = path.join(root, file);
  if (existsSync(abs)) throw new DraftPageError(`${file} already exists, so the page wasn't made`, "taken");
  // Asked before the page is written: a new pages folder can make a hand-rolled app look like a file router.
  const router = discoverRoutes(root).router;
  if (router === "links" || router === "none")
    throw new DraftPageError("This app has no router config inspa can read (its pages are switched by hand), so the page wasn't made", "no-router");

  let code = draftPageSource(component, name || titleOfSlug(slug));
  if (input.draft !== undefined) {
    if (!isDraftName(input.draft)) throw new DraftPageError(`Not a draft name: ${JSON.stringify(input.draft)}`, "invalid");
    const from = screenDraftFile(input.draft);
    const src = path.join(root, from);
    if (existsSync(src)) code = promotePrototypeSource(readFileSync(src, "utf8"), from, file, new Map()).code;
  }

  // The first folder this write makes, so a refusal takes it away again.
  let made: string | undefined;
  for (let dir = path.dirname(abs); dir.startsWith(root) && dir !== root && !existsSync(dir); dir = path.dirname(dir)) made = dir;
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, code);
  try {
    const wired = addRouteDeclaration(root, route, file, component);
    return {
      route,
      file,
      component,
      router: wired.router,
      ...(wired.file ? { routerFile: wired.file } : {}),
      files: wired.changed && wired.file ? [file, wired.file] : [file],
    };
  } catch (e) {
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
