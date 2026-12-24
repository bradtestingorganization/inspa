/**
 * What a share link holds: a static build of the app with sample data, ready for Inspa Cloud to serve.
 *
 * {@link buildSnapshot} is the whole flow: build the app (build.ts) → {@link assembleSnapshot} → scan every file
 * (scan.ts; any hit blocks with file, line and column). Nothing leaves the machine here; the CLI sends the files
 * (cli `share.ts`). They are served at `<files host>/s/<id>/app/`, and Inspa Cloud draws the page around them.
 *
 * An HTML/CSS project (build.ts `isStaticSite`) is a `pages` snapshot: its web files are copied, not built, every page
 * (an `.html` with `<html>`; a partial has none) gets the boot script, and each frame opens its own page
 * ({@link resolvePage}: `/` → `index.html`, `/about` → `about.html` or `about/index.html`).
 *
 * A Next app (next-export.ts `isNextApp`) is a `next` snapshot: a static export pinned to the snapshot's own
 * `/s/<id>/app` (Next has no relative base, so the address is needed before the build), every exported page gets the
 * boot script without the `<base>` pin, and each frame opens its route's folder (`/about` → `app/about/`), so Next's
 * router sees the route it exported.
 *
 * A React Router 7 framework app (react-router-export.ts `isReactRouterApp`) is a `react-router` snapshot: built with
 * `ssr: false` and every static route prerendered under the same pinned path, then served like a `next` one. A
 * TanStack Start app (build.ts `isTanStackStartApp`) is a `tanstack-start` snapshot, prerendered and served the same
 * way (tanstack-start-export.ts).
 *
 * Data: snapshots use made-up fixtures only. A fixture counts as made up only when its `from` says so (`synthetic` or
 * `synthetic:<what>`); what the recorder captured from a real API has its origin or `har:<file>` there and is refused.
 * The app's own seeded data (Ledgerly's `src/data/invoices.ts`, emitted by its build as `api/invoices`) ships as a file
 * of the build.
 *
 * The boot script makes a build that expects to be served from `/` work from the snapshot's sub-path: it pins the
 * document's base to `app/`, answers same-origin requests from the fixtures, sends other root-absolute same-origin
 * requests (`fetch("/api/invoices")`) to the same path under `app/`, and, for a frame on another route, puts that route
 * in the address before the app reads it. Nothing of the person's (frame session, cookies, storage, env) is read or
 * written by the snapshot: the build runs with a bare env and the boot script only reads the URL.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Fixture } from "../fixtures.js";
import {
  buildViteApp,
  builtEnvOptions,
  copyStaticSite,
  isStaticSite,
  isTanStackStartApp,
  isViteApp,
  readBuildDir,
  SnapshotBuildError,
  type SnapshotFile,
} from "./build.js";
import { buildNextApp, isNextApp, nextBasePath } from "./next-export.js";
import { buildReactRouterApp, isReactRouterApp } from "./react-router-export.js";
import { buildTanStackStartApp } from "./tanstack-start-export.js";
import { describeScanFinding, readBuiltEnv, type ScanFinding, scanSnapshot, withExtraBuiltEnv } from "./scan.js";

export interface SnapshotFrame {
  /** What the link's page calls it: `Invoices`. */
  name: string;
  /** The app route, root-absolute: `/invoices`. */
  route: string;
  /** The state's query, if any: `?state=empty`. */
  search?: string;
  /** The frame's size on the canvas; default 1280 × 800. */
  width?: number;
  height?: number;
}

/** A frame as the link opens it. */
export interface SnapshotPage {
  name: string;
  /** Relative to the snapshot's folder: `app/index.html?inspa-route=%2Finvoices`. */
  src: string;
  width: number;
  height: number;
}

/**
 * The sample data's files, built by the cli (core cannot import `@inspa/data`): the serialized `FixtureSet` (recorded
 * and credential-shaped entries already left out) and the bundled worker.
 */
export interface SnapshotData {
  /** How many fixture files are in it. */
  fixtures: number;
  /** `inspa-data/fixtures.json` under `app/`. */
  fixturesJson: string;
  /** `inspa-data-sw.js` under `app/` (its scope is `app/`, so it sits there, not in `inspa-data/`). */
  worker: string;
}

/**
 * `spa`: one app, every frame opens `app/index.html` on its route. `pages`: an HTML/CSS project, each frame opens its
 * own page file. The others are prerendered, and each frame opens its route's folder.
 */
export type SnapshotKind = "spa" | "pages" | "next" | "react-router" | "tanstack-start";

/** The kinds built for one fixed address (`<site path>/s/<id>/app/`), whose frames open their route's folder. */
const PINNED_KINDS: ReadonlySet<SnapshotKind> = new Set(["next", "react-router", "tanstack-start"]);

export class SnapshotRefusedError extends Error {}

/** A lower-case, unguessable id (20 base-32 characters, 100 bits): a link opens for anyone who has it. */
export function newSnapshotId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  return [...randomBytes(20)].map((b) => alphabet[b & 31]).join("");
}

/** True for a fixture someone made up (`from: "synthetic"` or `"synthetic:<what>"`), not one recorded from an API. */
export function isSyntheticFixture(f: Pick<Fixture, "from">): boolean {
  return f.from === "synthetic" || f.from.startsWith("synthetic:");
}

/** JSON safe inside a `<script>` element. */
const scriptJson = (v: unknown) =>
  JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

/** The query parameter a link uses to open a frame on its route. */
export const ROUTE_PARAM = "inspa-route";

/**
 * The boot script put first in the app's `<head>` (see the module comment). `depth` is how many folders below `app/`
 * the page sits (a `pages` snapshot's `app/about/index.html` is 1): the app's root is that many `../` up, and only a
 * page at the root gets the pinned `<base>` (a nested page's own relative links must keep resolving from its folder).
 */
export function bootScript(fixtures: readonly Fixture[], depth = 0, pinBase = true): string {
  const table = fixtures.map((f) => ({
    k: `${f.method.toUpperCase()} ${f.urlPattern}`,
    s: f.status,
    t: f.headers["content-type"] ?? "application/json",
    b: f.body,
  }));
  return `<script data-inspa-snapshot>(function(){
${depth > 0 || !pinBase ? `var base=new URL(${JSON.stringify("../".repeat(depth))},location.href);` : `var base=new URL("./",location.href);var b=document.createElement("base");b.href=base.href;document.head.prepend(b);`}
var fx=${scriptJson(table)};
function key(m,u){var q=new URLSearchParams(u.search),p=[];q.forEach(function(v,k){p.push([k,v])});p.sort(function(a,c){return a[0]<c[0]?-1:a[0]>c[0]?1:0});var s=new URLSearchParams(p).toString();return m.toUpperCase()+" "+u.pathname+(s?"?"+s:"")}
function find(m,u){var k=key(m,u);for(var i=0;i<fx.length;i++){if(fx[i].k===k)return fx[i]}return null}
function text(f){return typeof f.b==="string"?f.b:JSON.stringify(f.b)}
function under(u){return u.pathname.indexOf(base.pathname)===0?null:new URL(u.pathname.slice(1)+u.search+u.hash,base)}
var f0=window.fetch.bind(window);
window.fetch=function(input,init){var req=input instanceof Request?input:null;var raw=req?req.url:String(input);var u=new URL(raw,location.href);var m=(init&&init.method)||(req&&req.method)||"GET";
if(u.origin!==location.origin)return f0(input,init);
var f=find(m,u);if(f)return Promise.resolve(new Response(text(f),{status:f.s,headers:{"content-type":f.t}}));
var v=under(u);if(v)return f0(req?new Request(v.href,req):v.href,init);
return f0(input,init)};
var X=window.XMLHttpRequest;if(X){var xo=X.prototype.open,xs=X.prototype.send;
X.prototype.open=function(m,raw){var a=[].slice.call(arguments),u=new URL(String(raw),location.href);this.__inspaFx=null;this.__inspaSync=a.length>2&&!a[2];
if(u.origin===location.origin){var f=find(String(m),u);if(f)this.__inspaFx=f;else{var v=under(u);if(v)a[1]=v.href}}
return xo.apply(this,a)};
X.prototype.send=function(){var f=this.__inspaFx;if(!f)return xs.apply(this,arguments);var x=this,b=text(f);
function d(k,v){Object.defineProperty(x,k,{configurable:true,value:v})}
function done(){var t=x.responseType,r=b;if(t==="json"){try{r=JSON.parse(b)}catch(e){r=null}}else if(t==="blob")r=new Blob([b],{type:f.t});else if(t==="arraybuffer")r=new TextEncoder().encode(b).buffer;
d("readyState",4);d("status",f.s);d("statusText","");d("responseURL",location.href);d("response",r);if(t===""||t==="text")d("responseText",b);
d("getResponseHeader",function(n){return String(n).toLowerCase()==="content-type"?f.t:null});d("getAllResponseHeaders",function(){return "content-type: "+f.t+"\\r\\n"});
x.dispatchEvent(new Event("readystatechange"));x.dispatchEvent(new ProgressEvent("load"));x.dispatchEvent(new ProgressEvent("loadend"))}
if(x.__inspaSync)done();else setTimeout(done,0)}}
var q=new URLSearchParams(location.search),r=q.get(${JSON.stringify(ROUTE_PARAM)});
if(r&&r.charAt(0)==="/"&&r.charAt(1)!=="/"){q.delete(${JSON.stringify(ROUTE_PARAM)});var s=q.toString();history.replaceState(null,"",r+(s?"?"+s:"")+location.hash)}
})();</script>`;
}

/** Where the worker and its fixtures are, relative to `app/`. */
export const DATA_WORKER_FILE = "inspa-data-sw.js";
export const DATA_FIXTURES_FILE = "inspa-data/fixtures.json";

/**
 * Registers the data worker (DA-8) with the scope `app/`, relative to the page. Same first-load guard as the daemon's (overlay data-worker.ts): the first requests go out before the worker
 * controls the page, so it opens the page's address again once (a controlled page never does: no loop). No worker support or a
 * refused registration changes nothing.
 */
export function dataRegisterScript(depth = 0): string {
  return `<script data-inspa-data>(function(){var sw=navigator.serviceWorker;if(!sw)return;
var u0=location.href,root=new URL(${JSON.stringify("../".repeat(depth) || "./")},u0),n=performance.getEntriesByType&&performance.getEntriesByType("navigation")[0],c=!!sw.controller,r=!!n&&n.type==="reload";
sw.register(new URL(${JSON.stringify(`${DATA_WORKER_FILE}?static=${DATA_FIXTURES_FILE}`)},root).href,{scope:root.pathname}).then(function(){return sw.ready}).then(function(){if(!c&&!r)location.replace(u0)}).catch(function(){})})();</script>`;
}

/** The app's `index.html` with the boot script first in `<head>` and a `noindex` robots tag. */
export function withBootScript(html: string, fixtures: readonly Fixture[], depth = 0, pinBase = true, withData = false): string {
  // The register script goes first: the boot script's route handling rewrites the address, and the worker's place and the
  // reload (`location.replace(u0)`, the address the page was opened at) must come from the original one.
  const inject = `${withData ? dataRegisterScript(depth) : ""}${bootScript(fixtures, depth, pinBase)}<meta name="robots" content="noindex">`;
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + inject + html.slice(head.index + head[0].length);
  const htmlTag = /<html(?:\s[^>]*)?>/i.exec(html);
  if (htmlTag) return `${html.slice(0, htmlTag.index + htmlTag[0].length)}<head>${inject}</head>${html.slice(htmlTag.index + htmlTag[0].length)}`;
  return `<head>${inject}</head>${html}`;
}

/** Where a frame opens, relative to the snapshot's folder. `page`: the file its route resolved to (not for an `spa`). */
export function frameSrc(frame: SnapshotFrame, kind: SnapshotKind = "spa", page?: string): string {
  const q = new URLSearchParams(frame.search?.replace(/^\?/, "") ?? "");
  if (page !== undefined) {
    const s = q.toString();
    // A prerendered build is opened at its route's folder (`about/index.html` → `about/`), the URL its router expects.
    const file = PINNED_KINDS.has(kind) ? page.replace(/(^|\/)index\.html$/, "$1") : page;
    return `app/${file.split("/").map(encodeURIComponent).join("/")}${s ? `?${s}` : ""}`;
  }
  q.set(ROUTE_PARAM, frame.route);
  return `app/index.html?${q.toString()}`;
}

/** True for an HTML file that is a page, not a partial (the static server's rule: a partial has no `<html>`). */
const isPage = (f: SnapshotFile) => /\.html?$/i.test(f.path) && /<html[\s>]/i.test(f.data.toString());

/**
 * The page a `pages` snapshot's frame opens: `/` → `index.html`, `/pricing.html` as it is, `/about` → `about.html`
 * or `about/index.html`. Throws when the project has no such page.
 */
export function resolvePage(route: string, pages: ReadonlySet<string>): string {
  let p: string;
  try {
    p = decodeURIComponent(route.replace(/^\/+/, ""));
  } catch {
    p = route.replace(/^\/+/, "");
  }
  const candidates = p === "" || p.endsWith("/") ? [`${p}index.html`] : [p, `${p}.html`, `${p}/index.html`];
  const hit = candidates.find((c) => pages.has(c));
  if (!hit) throw new SnapshotRefusedError(`This project has no page for ${route}. Pick a frame on one of its pages.`);
  return hit;
}

export interface AssembleOptions {
  kind?: SnapshotKind;
  frames: readonly SnapshotFrame[];
  /** The app's build output (paths relative to its out dir). */
  app: readonly SnapshotFile[];
  /** Fixtures to answer the app's requests with; every one must be made up. */
  fixtures?: readonly Fixture[];
  /** The data worker and its fixtures. */
  data?: SnapshotData;
}

export interface AssembledSnapshot {
  /** Relative to the snapshot's folder; all under `app/`. */
  files: SnapshotFile[];
  pages: SnapshotPage[];
  /** Names of the frames the build has no page for: a route only the app's server can draw (`/invoices/42`). */
  leftOut: string[];
}

/** Past either, a Next build keeps only the pages that are shared. */
const ROOMY = { files: 250, bytes: 25_000_000 };

/**
 * Next writes about eight files for every page, so a site with hundreds of posts would be too much for a link. A small
 * app keeps all its pages, and its own links work everywhere; a big one keeps the pages in `opened`.
 */
function withoutUnshared(app: readonly SnapshotFile[], opened: ReadonlySet<string>): readonly SnapshotFile[] {
  if (app.length <= ROOMY.files && app.reduce((n, f) => n + Buffer.byteLength(f.data), 0) <= ROOMY.bytes) return app;
  const folder = (file: string) => file.slice(0, file.lastIndexOf("/") + 1);
  const pages = app.filter((f) => /(?:^|\/)index\.html$/.test(f.path)).map((f) => f.path);
  const drop = new Set(pages.filter((p) => !opened.has(p)).map(folder));
  // What Next writes beside a page: its data as .txt, some of it in folders of its own (`__next.docs/…`).
  return app.filter((f) => {
    if (f.path.startsWith("_next/") || !/\.(?:html|txt)$/.test(f.path)) return true;
    const part = f.path.replace(/(^|\/)__next.*$/, "$1index.txt");
    // Other files at the top (`robots.txt`) are nobody's page.
    return !/(?:^|\/)index\.(?:html|txt)$/.test(part) || !drop.has(folder(part));
  });
}

/** The build as a link holds it. Throws when a fixture isn't made up, and when no frame has a page. */
export function assembleSnapshot(opts: AssembleOptions): AssembledSnapshot {
  const kind = opts.kind ?? "spa";
  const fixtures = opts.fixtures ?? [];
  const recorded = fixtures.filter((f) => !isSyntheticFixture(f));
  if (recorded.length) {
    const list = recorded.map((f) => `${f.method} ${f.urlPattern} (from ${f.from})`).join(", ");
    throw new SnapshotRefusedError(`Links use sample data only, never data recorded from a real API: ${list}. Mark made-up fixtures with from: "synthetic".`);
  }
  if (!opts.frames.length) throw new SnapshotRefusedError("Pick at least one page to share.");
  for (const f of opts.frames) {
    if (!f.route.startsWith("/") || f.route.startsWith("//"))
      throw new SnapshotRefusedError(`A page's route must start with one "/": ${JSON.stringify(f.route)}`);
  }
  if (kind === "spa" && !opts.app.some((f) => f.path === "index.html")) throw new SnapshotBuildError("The build has no index.html.");
  const sample = opts.data?.fixtures ? opts.data : undefined;
  // Every page gets the boot script (any of them can be opened, and links move between them); partials don't. An app
  // with one page has it in index.html alone. A pinned build's own URLs are absolute, so it gets no `<base>` pin.
  const names = new Set(kind === "spa" ? ["index.html"] : opts.app.filter(isPage).map((f) => f.path));
  const pages: SnapshotPage[] = [];
  const leftOut: string[] = [];
  const opened = new Set<string>();
  let refused: unknown;
  for (const f of opts.frames) {
    try {
      const page = kind === "spa" ? undefined : resolvePage(f.route, names);
      if (page) opened.add(page);
      pages.push({ name: f.name, src: frameSrc(f, kind, page), width: f.width ?? 1280, height: f.height ?? 800 });
    } catch (e) {
      refused ??= e;
      leftOut.push(f.name);
    }
  }
  if (!pages.length) throw refused;
  const files: SnapshotFile[] = (kind === "next" ? withoutUnshared(opts.app, opened) : opts.app).map((f) => ({
    path: `app/${f.path}`,
    data: names.has(f.path) ? withBootScript(f.data.toString(), fixtures, f.path.split("/").length - 1, !PINNED_KINDS.has(kind), !!sample) : f.data,
  }));
  if (sample) files.push({ path: `app/${DATA_FIXTURES_FILE}`, data: sample.fixturesJson }, { path: `app/${DATA_WORKER_FILE}`, data: sample.worker });
  return { files, pages, leftOut };
}

export interface BuildSnapshotOptions {
  /** The app's folder. */
  root: string;
  /** The host that will serve it, `https://files.example/`: a pinned kind is built for its own path there. */
  siteUrl: string;
  frames: readonly SnapshotFrame[];
  fixtures?: readonly Fixture[];
  /** The data worker and fixtures to ship (cli `shareData`); they pass the same scan as the build. */
  data?: SnapshotData;
  /** Default: the app's own build, or a copy of an HTML/CSS project's files. */
  build?: (outDir: string) => Promise<void>;
  /** Default: {@link snapshotKindOf}. */
  kind?: SnapshotKind;
  /** Default: the project's env files and the process env (scan.ts `readBuiltEnv`). */
  env?: ReadonlyMap<string, string | readonly string[]>;
  id?: string;
}

export type BuildSnapshotResult =
  | ({ ok: true; id: string; kind: SnapshotKind } & AssembledSnapshot)
  | { ok: false; reason: "scan"; findings: ScanFinding[]; message: string };

/**
 * React Router, TanStack Start and Next first: each could pass for a plain Vite app or an HTML/CSS project, and a plain
 * build of any of them writes no index.html.
 */
export function snapshotKindOf(root: string): SnapshotKind {
  if (isReactRouterApp(root)) return "react-router";
  if (isTanStackStartApp(root)) return "tanstack-start";
  if (isNextApp(root)) return "next";
  return isStaticSite(root) ? "pages" : "spa";
}

/** Build, assemble and scan one snapshot. A build that fails throws; a key found in it is a result. */
export async function buildSnapshot(opts: BuildSnapshotOptions): Promise<BuildSnapshotResult> {
  const { root } = opts;
  const kind = opts.kind ?? snapshotKindOf(root);
  const id = opts.id ?? newSnapshotId();
  const basePath = nextBasePath(opts.siteUrl, id);
  // What a Next config's `env` resolved to: inlined into the bundle whatever its names, so the scan looks for it.
  let nextEnv: Record<string, string> = {};
  const build =
    opts.build ??
    (async (outDir: string) => {
      if (kind === "pages") return copyStaticSite(root, outDir);
      if (kind === "next") {
        nextEnv = (await buildNextApp({ root, outDir, basePath, routes: opts.frames.map((f) => f.route) })).env;
        return;
      }
      if (kind === "react-router") return buildReactRouterApp({ root, outDir, basePath });
      if (kind === "tanstack-start") return buildTanStackStartApp({ root, outDir, basePath, routes: opts.frames.map((f) => f.route) });
      if (!isViteApp(root))
        throw new SnapshotBuildError(
          "Links work with Vite, Next, React Router and TanStack Start apps and HTML/CSS projects for now. This app is none of them.",
        );
      return buildViteApp({ root, outDir });
    });
  const tmp = await mkdtemp(path.join(tmpdir(), "inspa-snapshot-"));
  try {
    const outDir = path.join(tmp, "out");
    await build(outDir);
    const made = assembleSnapshot({ kind, frames: opts.frames, app: readBuildDir(outDir), fixtures: opts.fixtures, data: opts.data });
    const builtEnv = opts.env ?? readBuiltEnv(root, process.env, await builtEnvOptions(root));
    const findings = scanSnapshot(
      made.files,
      withExtraBuiltEnv(builtEnv, nextEnv, (k) => `${k} (next.config env)`),
    );
    if (findings.length) {
      const lines = findings.slice(0, 20).map(describeScanFinding);
      const more = findings.length > lines.length ? `\n…and ${findings.length - lines.length} more` : "";
      return {
        ok: false,
        reason: "scan",
        findings,
        message: `Not shared: the build contains what looks like a key or a private setting. Remove it from the code that runs in the browser, then share again.\n${lines.join("\n")}${more}`,
      };
    }
    return { ok: true, id, kind, ...made };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
