/**
 * Makes the staged copy of a Next app one that `output: "export"` takes. Next refuses the whole app for one part that
 * needs a server, and most apps have some: API routes, a proxy (middleware), server actions, pages with a parameter.
 * A link shows how the pages look, so in the copy those parts are taken out or stood in for:
 * - route handlers, generated icons and sitemaps, the proxy and intercepting routes go;
 * - a file of server actions keeps its names, and each action fails when it is called;
 * - a page with a parameter is made for the routes that are shared (`/invoices/42`), and goes when there is none.
 * - `connection()`, which waits for a visitor, waits for nothing.
 * What still can't be made (a page that reads cookies) is found by building: {@link failedRoutes}, {@link dropRoutes}.
 */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");

const CODE = /\.(?:[jt]sx?|mjs)$/;
const PAGE = /^page\.(?:[jt]sx?|mdx?)$/;
/** Files the app router answers with, not pages. Next exports them only when they say `force-static`. */
const HANDLER = /^(?:route|sitemap|robots|manifest|(?:opengraph|twitter)-image\d*|(?:apple-)?icon\d*)\.[jt]sx?$/;
const PROXY = /^(?:middleware|proxy)\.[jt]s$/;
/** `(.)photo`, `(..)photo`, `(...)photo`: shown over another page by the server's router. */
const INTERCEPTS = /^\(\.{1,3}\)/;
const STAND_IN = "inspa-page";

const read = (file: string) => readFileSync(file, "utf8");
const drop = (file: string) => rmSync(file, { recursive: true, force: true });
/** The folder itself, or the one under `src/`: Next takes either. */
const folders = (stage: string, name: string) => [path.join(stage, name), path.join(stage, "src", name)].filter((d) => existsSync(d));

function walk(dir: string, visit: (file: string, name: string) => void): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== ".next" && entry.name !== ".git") walk(at, visit);
    } else visit(at, entry.name);
  }
}

/** A page's file, and the parts of its route: `["invoices", "[id]"]`. */
interface PageFile {
  file: string;
  parts: string[];
}

function pagesOf(stage: string): PageFile[] {
  const out: PageFile[] = [];
  for (const app of folders(stage, "app"))
    walk(app, (file, name) => {
      // Groups and slots are folders with no part in the address.
      if (PAGE.test(name))
        out.push({
          file,
          parts: path
            .relative(app, path.dirname(file))
            .split(path.sep)
            .filter((p) => p && !/^(?:\(.*\)|@.*)$/.test(p)),
        });
    });
  for (const pages of folders(stage, "pages"))
    walk(pages, (file, name) => {
      if (!/\.(?:[jt]sx?|mdx?)$/.test(name) || name.startsWith("_")) return;
      const parts = path
        .relative(pages, file)
        .replace(/\.\w+$/, "")
        .split(path.sep);
      if (parts.at(-1) === "index") parts.pop();
      out.push({ file, parts });
    });
  return out;
}

/** What `parts` are in `route`, or null when it is another page: `[id]` is one part, `[...slug]` the rest. */
export function paramsIn(parts: readonly string[], route: string): Record<string, string | string[]> | null {
  const given = route.split(/[?#]/)[0]!.split("/").filter(Boolean).map(decodeURIComponent);
  const params: Record<string, string | string[]> = {};
  for (const [i, part] of parts.entries()) {
    const rest = /^\[?\[\.{3}(.+?)\]\]?$/.exec(part);
    if (rest) {
      if (given.length <= i && !part.startsWith("[[")) return null;
      params[rest[1]!] = given.slice(i);
      return params;
    }
    const one = /^\[(.+)\]$/.exec(part);
    if (given[i] === undefined || (!one && given[i] !== part)) return null;
    if (one) params[one[1]!] = given[i]!;
  }
  return given.length === parts.length ? params : null;
}

const startsWith = (source: string, directive: string) =>
  ts
    .createSourceFile("a.tsx", source, ts.ScriptTarget.Latest)
    .statements.slice(0, 3)
    .some((s) => ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression) && s.expression.text === directive);

/** What a file of server actions exports, each failing when it is called. */
export function actionsStandIn(source: string): string {
  const file = ts.createSourceFile("a.tsx", source, ts.ScriptTarget.Latest, true);
  const names = new Set<string>();
  const exported = (n: ts.Node) => ts.canHaveModifiers(n) && ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  for (const s of file.statements) {
    if (ts.isFunctionDeclaration(s) && exported(s))
      names.add(ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? "default" : s.name!.text);
    else if (ts.isVariableStatement(s) && exported(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
    if (ts.isExportAssignment(s)) names.add("default");
    if (ts.isExportDeclaration(s) && !s.isTypeOnly && s.exportClause && ts.isNamedExports(s.exportClause))
      for (const e of s.exportClause.elements) names.add(e.name.text);
  }
  const fail = "() { throw new Error(\"This part needs the app's server, which a shared link doesn't have.\"); }";
  return (
    [...names].map((n) => (n === "default" ? `export default async function action${fail}` : `export async function ${n}${fail}`)).join("\n") + "\nexport {};\n"
  );
}

/** Makes a page with a parameter for the routes that are shared, or drops it. */
function givePages(page: PageFile, routes: readonly string[]): void {
  if (!page.parts.some((p) => p.startsWith("[")) || !PAGE.test(path.basename(page.file))) return;
  const makesItsOwn = (file: string) => /\bgenerateStaticParams\b/.test(read(file));
  if (makesItsOwn(page.file)) return;
  const params = routes.map((r) => paramsIn(page.parts, r)).filter((p) => p !== null);
  if (!params.length) return drop(page.file);
  const source = read(page.file);
  const dir = path.dirname(page.file);
  const ext = path.extname(page.file);
  renameSync(page.file, path.join(dir, `${STAND_IN}${ext}`));
  // Only what is known by name: everything of a client page can't be passed on, and a page's settings can't be either.
  const more = ["metadata", "generateMetadata", "viewport", "generateViewport"].filter((n) =>
    new RegExp(`export\\s+(?:async\\s+)?(?:const|function)\\s+${n}\\b`).test(source),
  );
  const from = JSON.stringify(`./${STAND_IN}${/\.mdx?$/.test(ext) ? ext : ""}`);
  writeFileSync(
    path.join(dir, "page.js"),
    `export { default${more.map((n) => `, ${n}`).join("")} } from ${from};\nexport function generateStaticParams() {\n  return ${JSON.stringify(params)};\n}\n`,
  );
}

export function makeStatic(stage: string, routes: readonly string[]): void {
  for (const dir of [stage, path.join(stage, "src")])
    if (existsSync(dir)) for (const name of readdirSync(dir)) if (PROXY.test(name)) drop(path.join(dir, name));
  for (const app of folders(stage, "app")) {
    const over = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) (INTERCEPTS.test(e.name) ? drop : over)(path.join(dir, e.name));
    };
    over(app);
    walk(app, (file, name) => {
      if (HANDLER.test(name) && !/dynamic\s*=\s*["']force-static["']/.test(read(file))) drop(file);
    });
  }
  for (const pages of folders(stage, "pages")) drop(path.join(pages, "api"));
  walk(stage, (file, name) => {
    if (!CODE.test(name)) return;
    const source = read(file);
    if (/["']use server["']/.test(source) && startsWith(source, "use server")) writeFileSync(file, actionsStandIn(source));
    // It only waits for a visitor to ask for the page; here nobody does.
    else if (/\bconnection\b[^;]*from\s+["']next\/server["']/.test(source)) writeFileSync(file, source.replace(/\bawait connection\(\)/g, "await undefined"));
  });
  for (const page of pagesOf(stage)) {
    if (/export\s+(?:async\s+)?(?:function|const)\s+getServerSideProps\b/.test(read(page.file))) drop(page.file);
    else givePages(page, routes);
  }
}

/** The routes a build said it couldn't make. */
export function failedRoutes(log: string): string[] {
  const said = [
    /prerendering page "([^"]+)"/g,
    /collect page data for (\/\S*)/g,
    /(?:Page|Route|route|on page) "(\/[^"]*)"/g,
    /Route (\/\S*) (?:couldn't|with|used)/g,
    /^\s+(\/\S*?)\/page: /gm,
  ];
  return [...new Set(said.flatMap((re) => [...log.matchAll(re)].map((m) => m[1]!.replace(/\/page$/, "") || "/")))];
}

/** Takes the pages of those routes out. How many files went. */
export function dropRoutes(stage: string, routes: readonly string[]): number {
  let gone = 0;
  for (const page of pagesOf(stage)) {
    const pattern = `/${page.parts.join("/")}`;
    if (!routes.some((r) => r === pattern || paramsIn(page.parts, r))) continue;
    drop(page.file);
    gone++;
  }
  return gone;
}
