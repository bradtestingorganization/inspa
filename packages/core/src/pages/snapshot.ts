/**
 * Share-link snapshots (#445, P0-10; master doc › Canvas screens › E15 › FR-17): a static build of the chosen frames
 * and states, pushed to the repo's `inspa-pages` branch and served by GitHub Pages at `owner.github.io/repo/s/<id>/`.
 *
 * {@link publishSnapshot} is the whole flow: check the public notice was accepted and Pages can serve it
 * (support.ts) → build the app (build.ts) → {@link assembleSnapshot} → scan every file (scan.ts; any hit blocks with
 * file, line and column) → push (git-publish.ts). Pages being off doesn't stop it (`canPublish`): the first snapshot
 * creates the `inspa-pages` branch a repo admin then selects, and the result carries `pagesSetup`, the steps that
 * make it live.
 *
 * A snapshot at `s/<id>/` is:
 * - `index.html`: the viewer, one labelled frame per chosen frame and state;
 * - `app/`: the app's production build, its `index.html` with a small boot script first in `<head>`;
 * - `snapshot.json`: id, title, createdAt and the frames (what pruning sorts by).
 *
 * An HTML/CSS project (build.ts `isStaticSite`) is a `pages` snapshot: its web files are copied, not built, every page
 * (an `.html` with `<html>`; a partial has none) gets the boot script, and each frame opens its own page
 * ({@link resolvePage}: `/` → `index.html`, `/about` → `about.html` or `about/index.html`).
 *
 * A Next app (next-export.ts `isNextApp`) is a `next` snapshot: a static export pinned to the snapshot's own
 * `<site path>/s/<id>/app` (Next has no relative base, so the site's address is needed before the build), every
 * exported page gets the boot script without the `<base>` pin, and each frame opens its route's folder
 * (`/about` → `app/about/`), so Next's router sees the route it exported.
 *
 * A React Router 7 framework app (react-router-export.ts `isReactRouterApp`) is a `react-router` snapshot: built with
 * `ssr: false` and every static route prerendered under the same pinned path, then served like a `next` one (each
 * frame opens its route's folder, no `<base>` pin). A TanStack Start app (build.ts `isTanStackStartApp`) is a
 * `tanstack-start` snapshot, prerendered and served the same way (tanstack-start-export.ts).
 *
 * Data: snapshots use synthetic fixtures only (FR-17 "No secrets"). A fixture counts as synthetic only when its
 * `from` says so (`synthetic` or `synthetic:<what>`); what the recorder (P0-1) captured from a real API has its
 * origin or `har:<file>` there and is refused. The app's own seeded data (Ledgerly's `src/data/invoices.ts`,
 * emitted by its build as `api/invoices`) is synthetic by construction and ships as a file of the build.
 *
 * The boot script makes a build that expects to be served from `/` work from the snapshot's sub-path: it pins the
 * document's base to `app/`, answers same-origin requests from the synthetic fixtures, sends other root-absolute
 * same-origin requests (`fetch("/api/invoices")`) to the same path under `app/`, and, for a frame on another route,
 * puts that route in the address before the app reads it. Nothing of the designer's (frame session, cookies,
 * storage, env) is read or written by the snapshot: the build runs with a bare env and the boot script only reads
 * the URL.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Fixture } from "../fixtures.js";
import { buildViteApp, builtEnvOptions, copyStaticSite, isStaticSite, isTanStackStartApp, isViteApp, readBuildDir, SnapshotBuildError } from "./build.js";
import { type PagesFile, pushSnapshot, SNAPSHOT_RECORD, type PushSnapshotResult } from "./git-publish.js";
import { buildNextApp, isNextApp, nextBasePath } from "./next-export.js";
import { buildReactRouterApp, isReactRouterApp } from "./react-router-export.js";
import { buildTanStackStartApp } from "./tanstack-start-export.js";
import { describeScanFinding, readBuiltEnv, type ScanFinding, scanSnapshot, withExtraBuiltEnv } from "./scan.js";
import { type GitHubRepoRef, PAGES_BRANCH, type PagesSupport, pagesSiteUrl, snapshotUrl } from "./support.js";

export interface SnapshotFrame {
  /** What the viewer labels it: `Invoices · Empty`. */
  name: string;
  /** The app route, root-absolute: `/invoices`. */
  route: string;
  /** The state's query, if any: `?state=empty`. */
  search?: string;
  /** The frame's size on the canvas; default 1280 × 800. */
  width?: number;
  height?: number;
  /** A `pages` or `next` snapshot only: the page file under `app/` the route resolved to (set by {@link assembleSnapshot}). */
  page?: string;
}

/**
 * An option of the open option set (#633, C06 Options), shown in the snapshot as a picture: the PNG the option shot
 * endpoint took of its own dev server (cli `GET /api/canvas/shot?option=<id>`).
 */
export interface SnapshotOptionShot {
  /** The variant id: `dense-pill-a`. Also the picture's file name, `options/<id>.png`. */
  id: string;
  /** What the viewer labels it: `Option A · Dense pill`. */
  name: string;
  png: Buffer;
  width: number;
  height: number;
  /** A draft's notes the designer chose to include (DX-3): read-only pins on its picture. */
  notes?: readonly SnapshotPinNote[];
}

/**
 * A note the designer pinned to an element of a draft, shown read-only on the snapshot with Include my notes (DX-3,
 * #1197): its marker number, its text and the element's top-left in the draft's px. Guests can't comment on a free
 * link (master doc › Decisions › Sharing); these are the designer's own.
 */
export interface SnapshotPinNote {
  n: number;
  text: string;
  x: number;
  y: number;
}

/** An option as `snapshot.json` lists it: its picture's path, not its bytes. */
export interface SnapshotOptionEntry {
  id: string;
  name: string;
  /** Relative to the snapshot's folder: `options/<id>.png`. */
  image: string;
  width: number;
  height: number;
  /** A draft's included notes (DX-3), inside the picture and in marker order. */
  notes?: SnapshotPinNote[];
}

/** A variant id (core `slugify` plus a letter); anything else could leave the `options/` folder. */
const OPTION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface SnapshotRecord {
  id: string;
  title: string;
  createdAt: string;
  frames: SnapshotFrame[];
  /** The open option set's options, as pictures (#633). Omitted when none were shot. */
  options?: SnapshotOptionEntry[];
  /**
   * Draft frames (DX-3, #1197; master doc › PF-Explore 03 Crit): screen drafts and explore drafts have no route in
   * the built app, so each is a picture of its harness page, shown side by side at a lo-fi look. Omitted when none.
   */
  drafts?: SnapshotOptionEntry[];
  /**
   * `spa` (default): one app, every frame opens `app/index.html` on its route. `pages`: an HTML/CSS project, each
   * frame opens its own page file (`/pricing.html` → `app/pricing.html`). `next`: a Next static export, each frame
   * opens its route's exported folder (`/about` → `app/about/`). `react-router`: a React Router 7 app prerendered
   * the same way (`/about` → `app/about/`). `tanstack-start`: a TanStack Start app prerendered the same way.
   */
  kind?: SnapshotKind;
  /** Sample data the snapshot ships with its worker (DA-8): what the Share popover's "Includes sample data" counts. */
  data?: SnapshotDataSummary;
}

/** What shipped of `inspa/fixtures/`: fixture files per state folder (`{ data: 2, empty: 1 }`) and their total. */
export interface SnapshotDataSummary {
  fixtures: number;
  states: Record<string, number>;
}

/**
 * The data service worker's files for a snapshot (DA-8), built by the cli (core cannot import `@inspa/data`): the
 * serialized `FixtureSet` (recorded and credential-shaped entries already left out) and the bundled worker.
 */
export interface SnapshotData extends SnapshotDataSummary {
  /** `inspa-data/fixtures.json` under `app/`. */
  fixturesJson: string;
  /** `inspa-data-sw.js` under `app/` (its scope is `app/`, so it sits there, not in `inspa-data/`). */
  worker: string;
}

export type SnapshotKind = "spa" | "pages" | "next" | "react-router" | "tanstack-start";

/** The kinds built for one fixed address (`<site path>/s/<id>/app/`), whose frames open their route's folder. */
const PINNED_KINDS: ReadonlySet<SnapshotKind> = new Set(["next", "react-router", "tanstack-start"]);

/** What a pinned kind is called in a message. */
const PINNED_NAMES: Partial<Record<SnapshotKind, string>> = {
  next: "Next",
  "react-router": "React Router",
  "tanstack-start": "TanStack Start",
};

export class SnapshotRefusedError extends Error {}

/** A lower-case, unguessable id (20 base-32 characters, 100 bits): a Pages site is public to anyone with the URL. */
export function newSnapshotId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  return [...randomBytes(20)].map((b) => alphabet[b & 31]).join("");
}

/** True for a fixture someone made up (`from: "synthetic"` or `"synthetic:<what>"`), not one recorded from an API. */
export function isSyntheticFixture(f: Pick<Fixture, "from">): boolean {
  return f.from === "synthetic" || f.from.startsWith("synthetic:");
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** JSON safe inside a `<script>` element. */
const scriptJson = (v: unknown) =>
  JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

/** The query parameter the viewer uses to open a frame on its route. */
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
 * Registers the data worker (DA-8) with the scope `app/`, relative to the page so a Pages subpath (`/<repo>/s/<id>/app/`)
 * just works. Same first-load guard as the daemon's (overlay data-worker.ts): the first requests go out before the worker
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

/** Where a frame's iframe points, relative to the viewer: `app/index.html?state=empty&inspa-route=%2Finvoices`. */
export function frameSrc(frame: SnapshotFrame, kind: SnapshotKind = "spa"): string {
  const q = new URLSearchParams(frame.search?.replace(/^\?/, "") ?? "");
  if (frame.page) {
    const s = q.toString();
    // A Next export or a prerendered React Router build is opened at its route's folder (`about/index.html` →
    // `about/`), the URL its router expects.
    const page = PINNED_KINDS.has(kind) ? frame.page.replace(/(^|\/)index\.html$/, "$1") : frame.page;
    return `app/${page.split("/").map(encodeURIComponent).join("/")}${s ? `?${s}` : ""}`;
  }
  q.set(ROUTE_PARAM, frame.route);
  return `app/index.html?${q.toString()}`;
}

/** True for an HTML file that is a page, not a partial (the static server's rule: a partial has no `<html>`). */
const isPage = (f: PagesFile) => /\.html?$/i.test(f.path) && /<html[\s>]/i.test(f.data.toString());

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

/** A draft's notes as numbered pins over its picture, placed in % so they stay on their element as the picture scales. */
function draftPins(d: SnapshotOptionEntry): string {
  const pct = (v: number, of: number) => `${Math.round((v / Math.max(1, of)) * 10_000) / 100}%`;
  return (d.notes ?? [])
    .map((n) => `<span class="pin" data-note="${n.n}" style="left:${pct(n.x, d.width)};top:${pct(n.y, d.height)}" aria-hidden="true">${n.n}</span>`)
    .join("");
}

/** A draft's notes as a read-only list under its picture: "Notes from the designer". */
function draftNotes(d: SnapshotOptionEntry): string {
  if (!d.notes?.length) return "";
  const items = d.notes.map((n) => `<li value="${n.n}">${escapeHtml(n.text)}</li>`).join("");
  return `<div class="notes"><h3>Notes from the designer</h3><ol>${items}</ol></div>`;
}

/** The viewer page: every chosen frame at its canvas size, labelled. Uses system colours only (light and dark). */
export function viewerHtml(record: SnapshotRecord): string {
  const frames = record.frames
    .map((f) => {
      const w = f.width ?? 1280;
      const h = f.height ?? 800;
      return `<figure><figcaption>${escapeHtml(f.name)}</figcaption><iframe src="${escapeHtml(frameSrc(f, record.kind))}" width="${w}" height="${h}" title="${escapeHtml(f.name)}" loading="lazy"></iframe></figure>`;
    })
    .join("\n");
  const options = (record.options ?? [])
    .map(
      (o) =>
        `<figure><figcaption>${escapeHtml(o.name)}</figcaption><img src="${escapeHtml(o.image)}" width="${o.width}" height="${o.height}" alt="${escapeHtml(o.name)}" loading="lazy"></figure>`,
    )
    .join("\n");
  const optionsSection = options ? `\n<section aria-labelledby="options"><h2 id="options">Options</h2>\n${options}\n</section>` : "";
  const drafts = (record.drafts ?? [])
    .map(
      (d) =>
        `<figure class="lofi" data-draft="${escapeHtml(d.id)}"><figcaption>${escapeHtml(d.name)} <span class="tag">Draft</span></figcaption><div class="shot"><img src="${escapeHtml(d.image)}" width="${d.width}" height="${d.height}" alt="${escapeHtml(d.name)}" loading="lazy">${draftPins(d)}</div>${draftNotes(d)}</figure>`,
    )
    .join("\n");
  const draftsSection = drafts ? `\n<section aria-labelledby="drafts"><h2 id="drafts">Drafts</h2>\n<div class="side">\n${drafts}\n</div>\n</section>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(record.title)}</title>
<style>
:root{color-scheme:light dark;font:14px/1.45 system-ui,sans-serif}
body{margin:0;padding:24px 16px 48px;background:Canvas;color:CanvasText}
header{max-width:1280px;margin:0 auto 24px}
h1{font-size:20px;margin:0 0 4px}
p{margin:0;color:GrayText}
main{display:flex;flex-direction:column;align-items:center;gap:32px}
figure{margin:0;max-width:100%}
figcaption{font-weight:600;margin:0 0 8px}
section{display:flex;flex-direction:column;align-items:center;gap:32px;margin-top:16px;width:100%}
h2{font-size:16px;margin:0;width:100%;max-width:1280px}
img{display:block;max-width:100%;height:auto;border:1px solid GrayText;border-radius:6px}
iframe{display:block;max-width:100%;border:1px solid GrayText;border-radius:6px;background:Canvas}
.side{display:flex;flex-wrap:wrap;justify-content:center;align-items:flex-start;gap:24px;width:100%}
.side figure{flex:1 1 280px;max-width:640px}
.lofi img{filter:grayscale(1) contrast(1.15);border:1.5px dashed GrayText;width:100%}
.shot{position:relative}
.pin{position:absolute;transform:translate(-4px,-20px);min-width:20px;height:20px;padding:0 5px;box-sizing:border-box;border-radius:10px 10px 10px 2px;background:CanvasText;color:Canvas;font-size:11px;font-weight:600;line-height:20px;text-align:center}
.notes h3{font-size:12px;margin:12px 0 4px;color:GrayText;font-weight:600}
.notes ol{margin:0;padding-left:22px;font-size:13px;line-height:19px}
.tag{font-weight:500;font-size:11px;padding:1px 6px;margin-left:6px;border:1px dashed GrayText;border-radius:4px;color:GrayText}
</style>
</head>
<body>
<header><h1>${escapeHtml(record.title)}</h1><p>A snapshot with sample data, made with inspa on ${escapeHtml(record.createdAt.slice(0, 10))}. View only.</p></header>
<main>
${frames}${optionsSection}${draftsSection}
</main>
</body>
</html>
`;
}

export interface AssembleOptions {
  record: SnapshotRecord;
  /** The app's build output (paths relative to its out dir). */
  app: readonly PagesFile[];
  /** Fixtures to answer the app's requests with; every one must be synthetic. */
  fixtures?: readonly Fixture[];
  /** The open option set's options as pictures (#633): written to `options/<id>.png` and listed in the record. */
  options?: readonly SnapshotOptionShot[];
  /** Draft frames as pictures (DX-3): written to `drafts/<id>.png` and listed in the record. */
  drafts?: readonly SnapshotOptionShot[];
  /** The data worker and its fixtures (DA-8); without it the snapshot is built exactly as before. */
  data?: SnapshotData;
}

/** The pictures' files under `folder/` and their record entries. Throws on an id that isn't a variant or draft id. */
function optionFiles(
  options: readonly SnapshotOptionShot[],
  folder: "options" | "drafts" = "options",
): {
  files: PagesFile[];
  entries: SnapshotOptionEntry[];
} {
  const files: PagesFile[] = [];
  const entries: SnapshotOptionEntry[] = [];
  const seen = new Set<string>();
  for (const o of options) {
    if (!OPTION_ID_RE.test(o.id) || seen.has(o.id))
      throw new SnapshotRefusedError(`Not ${folder === "drafts" ? "a draft" : "an option"} id: ${JSON.stringify(o.id)}`);
    seen.add(o.id);
    const image = `${folder}/${o.id}.png`;
    files.push({ path: image, data: o.png });
    const notes = pinNotes(o);
    entries.push({
      id: o.id,
      name: o.name,
      image,
      width: o.width,
      height: o.height,
      ...(notes.length ? { notes } : {}),
    });
  }
  return { files, entries };
}

/** A picture's notes in marker order, each pin kept inside the picture and its text trimmed; empty ones dropped. */
function pinNotes(o: Pick<SnapshotOptionShot, "notes" | "width" | "height">): SnapshotPinNote[] {
  const inside = (v: number, max: number) => Math.min(Math.max(0, Math.round(Number.isFinite(v) ? v : 0)), Math.max(0, max - 1));
  return (o.notes ?? [])
    .map((n) => ({ n: Math.trunc(n.n), text: n.text.trim().slice(0, 2000), x: inside(n.x, o.width), y: inside(n.y, o.height) }))
    .filter((n) => n.text && n.n >= 1)
    .sort((a, b) => a.n - b.n);
}

/** The files of snapshot `record.id`, relative to its `s/<id>/` folder. Throws when a fixture isn't synthetic. */
export function assembleSnapshot(opts: AssembleOptions): PagesFile[] {
  const fixtures = opts.fixtures ?? [];
  const recorded = fixtures.filter((f) => !isSyntheticFixture(f));
  if (recorded.length) {
    const list = recorded.map((f) => `${f.method} ${f.urlPattern} (from ${f.from})`).join(", ");
    throw new SnapshotRefusedError(
      `Snapshots use sample data only, never data recorded from a real API: ${list}. Mark made-up fixtures with from: "synthetic".`,
    );
  }
  // A crit link of drafts alone (an explore set) has no routed frame; it still needs something to show.
  if (!opts.record.frames.length && !opts.drafts?.length) throw new SnapshotRefusedError("Pick at least one frame to snapshot.");
  for (const f of opts.record.frames) {
    if (!f.route.startsWith("/") || f.route.startsWith("//"))
      throw new SnapshotRefusedError(`A frame's route must start with one "/": ${JSON.stringify(f.route)}`);
  }
  const index = opts.app.find((f) => f.path === "index.html");
  if (!index) throw new SnapshotBuildError("The build has no index.html.");
  const shots = optionFiles(opts.options ?? []);
  const draftShots = optionFiles(opts.drafts ?? [], "drafts");
  const sample = opts.data?.fixtures ? opts.data : undefined;
  const withOptions = (r: SnapshotRecord): SnapshotRecord => ({
    ...r,
    ...(shots.entries.length ? { options: shots.entries } : {}),
    ...(draftShots.entries.length ? { drafts: draftShots.entries } : {}),
    ...(sample ? { data: { fixtures: sample.fixtures, states: sample.states } } : {}),
  });
  const dataFiles: PagesFile[] = sample
    ? [
        { path: `app/${DATA_FIXTURES_FILE}`, data: sample.fixturesJson },
        { path: `app/${DATA_WORKER_FILE}`, data: sample.worker },
      ]
    : [];
  if (opts.record.kind === "pages" || (opts.record.kind && PINNED_KINDS.has(opts.record.kind))) {
    // Every page gets the boot script (any of them can be opened, and links move between them); partials don't.
    // A Next export's (or React Router build's) own URLs are absolute under its base path, so it gets no `<base>` pin.
    const pinBase = opts.record.kind === "pages";
    const pages = opts.app.filter(isPage);
    const names = new Set(pages.map((f) => f.path));
    const record: SnapshotRecord = withOptions({
      ...opts.record,
      frames: opts.record.frames.map((f) => ({
        ...f,
        page: resolvePage(f.route, names),
      })),
    });
    const app = opts.app.map((f) =>
      names.has(f.path)
        ? {
            path: `app/${f.path}`,
            data: withBootScript(f.data.toString(), fixtures, f.path.split("/").length - 1, pinBase, !!sample),
          }
        : { path: `app/${f.path}`, data: f.data },
    );
    return [
      { path: "index.html", data: viewerHtml(record) },
      { path: SNAPSHOT_RECORD, data: `${JSON.stringify(record, null, 2)}\n` },
      ...shots.files,
      ...draftShots.files,
      ...dataFiles,
      ...app,
    ];
  }
  const app = opts.app.map((f) =>
    f === index
      ? {
          path: "app/index.html",
          data: withBootScript(f.data.toString(), fixtures, 0, true, !!sample),
        }
      : { path: `app/${f.path}`, data: f.data },
  );
  const record = withOptions(opts.record);
  return [
    { path: "index.html", data: viewerHtml(record) },
    { path: SNAPSHOT_RECORD, data: `${JSON.stringify(record, null, 2)}\n` },
    ...shots.files,
    ...draftShots.files,
    ...dataFiles,
    ...app,
  ];
}

export interface PublishSnapshotOptions {
  /** The app's folder, inside its git repo. */
  root: string;
  /** The git remote to push to (name or URL). */
  remote: string;
  title: string;
  frames: SnapshotFrame[];
  fixtures?: readonly Fixture[];
  /** The open option set's options as pictures (#633); they pass the same scan as the build. */
  options?: readonly SnapshotOptionShot[];
  /** Draft frames as pictures (DX-3): shown side by side at a lo-fi look; they pass the same scan as the build. */
  drafts?: readonly SnapshotOptionShot[];
  /** The data worker and fixtures to ship (DA-8, cli `buildSnapshotData`); they pass the same scan as the build. */
  data?: SnapshotData;
  /** The designer accepted that a Pages snapshot is public to anyone with the link (asked once per project). */
  publicAcknowledged: boolean;
  /** From {@link classifyPagesSupport}; when given and not ok, nothing is built, unless it says `canPublish` (Pages off). */
  support?: PagesSupport;
  /**
   * The GitHub repo behind `remote`: a Next export needs the site's address before it builds, and when `support`
   * doesn't know it the address is GitHub's default for this repo (support.ts `pagesSiteUrl`).
   */
  repo?: GitHubRepoRef;
  /** Default: the app's Vite build or Next static export, or a copy of an HTML/CSS project's files. */
  build?: (outDir: string) => Promise<void>;
  /**
   * Default: `react-router` for a React Router 7 framework app (react-router-export.ts `isReactRouterApp`), `next` for
   * a Next app (next-export.ts `isNextApp`), `pages` for an HTML/CSS project (build.ts `isStaticSite`), else `spa`.
   */
  kind?: SnapshotKind;
  /** Default: the project's env files and the process env (scan.ts `readBuiltEnv`). */
  env?: ReadonlyMap<string, string | readonly string[]>;
  id?: string;
  now?: () => Date;
  siteLimitBytes?: number;
  gitEnv?: Record<string, string>;
}

export type PublishSnapshotResult =
  | ({
      ok: true;
      id: string;
      /** Null when the site's address isn't known yet (Pages off). */
      url: string | null;
      files: number;
      bytes: number;
      ms: number;
      /** Pages is off: the snapshot is on `inspa-pages` and goes live at `url` once a repo admin follows `steps`. */
      pagesSetup?: { message: string; steps: string[]; url: string | null };
    } & PushSnapshotResult)
  | { ok: false; reason: "public-unacknowledged"; message: string }
  | {
      ok: false;
      reason: "unsupported";
      support: Exclude<PagesSupport, { ok: true }>;
      message: string;
    }
  | { ok: false; reason: "scan"; findings: ScanFinding[]; message: string };

/** Build, assemble, scan and push one snapshot. Build and push failures throw; a block is a result. */
export async function publishSnapshot(opts: PublishSnapshotOptions): Promise<PublishSnapshotResult> {
  const started = Date.now();
  if (!opts.publicAcknowledged) {
    return {
      ok: false,
      reason: "public-unacknowledged",
      message: "A snapshot on GitHub Pages is public to anyone with the link. Confirm that once for this project before publishing.",
    };
  }
  if (opts.support && !opts.support.ok && !opts.support.canPublish)
    return {
      ok: false,
      reason: "unsupported",
      support: opts.support,
      message: opts.support.message,
    };
  // A Next app is exported (checked first: one with a root index.html would otherwise pass for an HTML/CSS project);
  // an HTML/CSS project is its own site, copied as it is, one page per frame.
  // React Router and TanStack Start apps are checked first too: each has a vite.config, and a plain Vite build of
  // either writes no index.html.
  const kind: SnapshotKind =
    opts.kind ??
    (isReactRouterApp(opts.root)
      ? "react-router"
      : isTanStackStartApp(opts.root)
        ? "tanstack-start"
        : isNextApp(opts.root)
          ? "next"
          : isStaticSite(opts.root)
            ? "pages"
            : "spa");
  const id = opts.id ?? newSnapshotId();
  const siteUrl = opts.support?.siteUrl ?? (opts.repo ? pagesSiteUrl(opts.repo) : null);
  if (PINNED_KINDS.has(kind) && !opts.build && !siteUrl)
    throw new SnapshotRefusedError(
      `A ${PINNED_NAMES[kind]} app's snapshot needs its GitHub Pages address, and this project's isn't known. Share a Live or Private link instead.`,
    );
  // What a Next config's `env` resolved to: inlined into the bundle whatever its names, so the scan looks for it.
  let nextEnv: Record<string, string> = {};
  const build =
    opts.build ??
    (async (outDir: string) => {
      if (kind === "pages") return copyStaticSite(opts.root, outDir);
      if (kind === "next") {
        nextEnv = (
          await buildNextApp({
            root: opts.root,
            outDir,
            basePath: nextBasePath(siteUrl!, id),
          })
        ).env;
        return;
      }
      if (kind === "react-router")
        return buildReactRouterApp({
          root: opts.root,
          outDir,
          basePath: nextBasePath(siteUrl!, id),
        });
      if (kind === "tanstack-start")
        return buildTanStackStartApp({
          root: opts.root,
          outDir,
          basePath: nextBasePath(siteUrl!, id),
          routes: opts.frames.map((f) => f.route),
        });
      if (!isViteApp(opts.root))
        throw new SnapshotBuildError(
          "Snapshots build Vite, Next, React Router and TanStack Start apps and HTML/CSS projects for now; this app is none of them. Share a Live or Private link instead.",
        );
      return buildViteApp({ root: opts.root, outDir });
    });
  const tmp = await mkdtemp(path.join(tmpdir(), "inspa-snapshot-"));
  try {
    const outDir = path.join(tmp, "out");
    await build(outDir);
    const record: SnapshotRecord = {
      id,
      title: opts.title,
      createdAt: (opts.now?.() ?? new Date()).toISOString(),
      frames: opts.frames,
      ...(kind !== "spa" ? { kind } : {}),
    };
    const files = assembleSnapshot({
      record,
      app: readBuildDir(outDir),
      fixtures: opts.fixtures,
      options: opts.options,
      drafts: opts.drafts,
      data: opts.data,
    });
    const builtEnv = opts.env ?? readBuiltEnv(opts.root, process.env, await builtEnvOptions(opts.root));
    const findings = scanSnapshot(
      files,
      withExtraBuiltEnv(builtEnv, nextEnv, (k) => `${k} (next.config env)`),
    );
    if (findings.length) {
      const lines = findings.slice(0, 20).map(describeScanFinding);
      const more = findings.length > lines.length ? `\n…and ${findings.length - lines.length} more` : "";
      return {
        ok: false,
        reason: "scan",
        findings,
        message: `Not published: the build contains what looks like a key or a built env value. Remove it from the app's client code or env, then share again.\n${lines.join("\n")}${more}`,
      };
    }
    const pushed = await pushSnapshot({
      repoDir: opts.root,
      remote: opts.remote,
      id,
      files,
      siteLimitBytes: opts.siteLimitBytes,
      gitEnv: opts.gitEnv,
    });
    const bytes = files.reduce((n, f) => n + (typeof f.data === "string" ? Buffer.byteLength(f.data) : f.data.length), 0);
    const url = opts.support?.ok ? snapshotUrl(opts.support.siteUrl, id) : null;
    // Pages is off (`canPublish`): the branch exists now, so what's left is the admin's part of the steps.
    const pagesSetup =
      opts.support && !opts.support.ok
        ? {
            message: `Published to "${PAGES_BRANCH}". GitHub Pages isn't on yet, so the link works once a repo admin turns it on for "${PAGES_BRANCH}".`,
            steps: (opts.support.steps ?? []).slice(1),
            url: opts.support.siteUrl ? snapshotUrl(opts.support.siteUrl, id) : null,
          }
        : undefined;
    return {
      ok: true,
      id,
      url,
      files: files.length,
      bytes,
      ms: Date.now() - started,
      ...pushed,
      ...(pagesSetup ? { pagesSetup } : {}),
    };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
