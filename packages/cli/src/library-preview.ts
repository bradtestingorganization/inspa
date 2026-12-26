/**
 * Live previews of a project's own parts, for the Library screens.
 *
 * One small page draws many parts at once: the editor lays out its tiles, tells the page where each one is, and the
 * page renders the real component there. The components, their styles and React itself come from the app's own Vite dev
 * server (which answers any localhost page), so an edit shows here through the same hot reload as on the canvas. It is
 * served from a port of its own: the project's code never runs on the editor's origin, and nothing is added to the app.
 * An app without Vite gets one beside it for this (library-bundler.ts), and wears the styles its own pages are served.
 *
 * A part is drawn from a real use of it on the project's own pages, or, when none stands alone, from its defaults. One
 * that can't be drawn alone says so to the editor; nothing is made up in its place.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { ensureScratchDir, exampleAt, type ExampleImport, libraryParts, type LibraryPart } from "@inspa/core";
import { findViteConfig } from "./devserver.js";
import { drawsReact, hasPackage, startBundler } from "./library-bundler.js";

/** Where an import is on the app's dev server. */
interface UrlImport {
  local: string;
  imported: string;
  url: string;
}

export interface PreviewPart {
  code: string | null;
  imports: UrlImport[];
  css?: string[];
  /** With no use to draw from: the component itself and the props it needs. */
  self?: UrlImport;
  props?: Record<string, string | number | boolean>;
  /** The words inside it when it takes some and no page says any: its own name. */
  words?: string;
  /** The part itself, which props and words are for, when more goes round it: an import, or a piece of one (`Tabs.Root`). */
  target?: string;
}

// allow-raw-hex: the dark ground a project's own part is shown on, on a page with none of our tokens
const DARK = "background:#18181b;color:#fafafa";

/** Vite's file name for a package it bundled ahead: `@radix-ui/react-slot` → `@radix-ui_react-slot`. */
const depFile = (spec: string) => spec.replace(/\//g, "_").replace(/\./g, "__");

/** The URL Vite gave `spec` in a module it served, so the preview shares the app's own copy of a package. */
export function dependencyUrl(served: string, spec: string): string {
  const name = depFile(spec).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`["'](/[^"']*/deps/${name}\\.js\\?v=[^"']+)["']`).exec(served)?.[1] ?? `/@id/${spec}`;
}

export interface LibraryPreview {
  /** The page's address, or null when the app has no Vite dev server to draw parts with. */
  url(): Promise<string | null>;
  close(): void;
}

export function createLibraryPreview(opts: { root: string; devUrl: string | undefined }): LibraryPreview {
  const app = opts.devUrl ? new URL(opts.devUrl.endsWith("/") ? opts.devUrl : `${opts.devUrl}/`) : null;
  /** The Vite the parts come from: the app's own, or one beside it. */
  let base = app;
  const vite = !!findViteConfig(opts.root);
  let bundler: ReturnType<typeof startBundler> | undefined;
  /** Every module the tiles are made of. */
  const needed = (): string[] =>
    parts().flatMap(({ file, example, snippet }) => [
      ...[file, ...[...(example?.imports ?? []), ...(snippet?.imports ?? [])].map((i) => i.file)].flatMap((f) => (f ? `/${f.replace(/\\/g, "/")}` : [])),
      ...(example?.imports ?? []).flatMap((i) => (i.file || i.spec.startsWith(".") ? [] : i.spec)),
      ...(snippet?.imports ?? []).flatMap((i) => (!i.file && i.from) || []),
    ]);
  const ready = async (): Promise<void> => {
    if (vite) return;
    bundler ??= startBundler(opts.root, needed);
    const mine = bundler;
    try {
      base = new URL(await mine.url);
    } catch (e) {
      // The next look tries again: it may only have been offline.
      if (bundler === mine) bundler = undefined;
      throw e;
    }
  };
  const at = (file: string) => new URL(file.replace(/^\//, ""), base!).href;
  const served = async (file: string): Promise<string> => {
    const res = await fetch(at(file), { headers: { accept: "*/*" } });
    return res.ok ? res.text() : "";
  };
  const asked = new Map<string, Promise<string | null>>();
  let count = 0;
  /**
   * Where Vite keeps a package now. It bundles packages again whenever a new one is needed and then answers 504 for the
   * old address, and it remembers old addresses of modules it served before. So it is asked through a module of our
   * own, in the scratch folder git and the app never look at, with an address it hasn't seen.
   */
  const bundled = (spec: string): Promise<string | null> => {
    const known = asked.get(spec);
    if (known) return known;
    const ask = async () => {
      if (!hasPackage(opts.root, spec)) return null;
      const file = path.join(await ensureScratchDir(opts.root), "cache", "preview", `${depFile(spec)}.js`);
      if (!existsSync(file)) {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, `import * as m from ${JSON.stringify(spec)};\nexport default m;\n`);
      }
      const text = await served(`.inspa/cache/preview/${depFile(spec)}.js?i=${process.pid}-${++count}`);
      return /\bfrom "([^"]+)"/.exec(text)?.[1] ?? null;
    };
    const url = ask().catch(() => null);
    asked.set(spec, url);
    // Kept only for the tiles asked about together.
    void url.then(() => setTimeout(() => asked.delete(spec), 200).unref());
    return url;
  };
  /**
   * Where each import is, or null when one has no address: a `#name` of package.json that is a package has none, as a
   * browser cuts an address at its `#`. The dev server would get an empty name and tell every page the build is broken.
   */
  const urls = async (imports: readonly ExampleImport[], from: string): Promise<UrlImport[] | null> => {
    if (imports.some((i) => !i.file && i.spec.includes("#"))) return null;
    const text = imports.some((i) => !i.file) ? await served(from).catch(() => "") : "";
    return Promise.all(
      imports.map(async (i) => ({
        local: i.local,
        imported: i.imported,
        url: i.file ? at(i.file) : new URL((await bundled(i.spec)) ?? dependencyUrl(text, i.spec), base!).href,
      })),
    );
  };

  /** A library's own styles, for a part that comes with them. */
  const sheets = (part: LibraryPart) => (part.snippet?.css ?? []).map((c) => new URL(`/@id/${c}`, base!).href);

  // A screen of tiles asks for every part at once: they are read together.
  let read: { at: number; parts: LibraryPart[] } | undefined;
  const parts = (again = false): LibraryPart[] => {
    if (!read || again || Date.now() - read.at > 3000) {
      const next = libraryParts(opts.root);
      read = { at: Date.now(), parts: next };
    }
    return read.parts;
  };

  /** One part (`file#Name`) or one piece of a page (`file:line:column`), ready to draw. */
  const partFor = async (id: string, plain: boolean): Promise<PreviewPart | null> => {
    const hash = id.indexOf("#");
    if (hash < 0) {
      const e = exampleAt(opts.root, id);
      const imports = e && (await urls(e.imports, id.replace(/(:\d+){2}$/, "")));
      return imports ? { code: e.code, imports } : null;
    }
    const known = (p: LibraryPart) => p.id === id;
    // One written since the last read is not in it yet, and the page keeps the first answer it gets.
    const part = parts().find(known) ?? parts(true).find(known);
    if (!part) return null;
    if (part.example && !plain) {
      const imports = await urls(part.example.imports, part.example.src.replace(/(:\d+){2}$/, ""));
      return imports && { code: part.example.code, imports, ...(part.snippet ? { target: part.snippet.tag, css: sheets(part) } : {}) };
    }
    // A part made of parts (a dialog, a table) is nothing with only its name inside.
    if (!part.props0 || part.with.length) return null;
    return {
      code: null,
      imports: [],
      self: { local: part.name, imported: part.exportName, url: at(part.file) },
      props: part.props0,
      ...(part.takesChildren ? { words: part.name } : {}),
    };
  };

  /** A Vite app's page. */
  const entry = (): string => {
    const file = path.join(opts.root, "index.html");
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  };
  const classOf = (html: string, tag: string) => new RegExp(`<${tag}\\b[^>]*\\sclass="([^"]*)"`).exec(html)?.[1] ?? "";
  /** The stylesheets the app's own entry loads, in its order, as the dev server serves them. */
  const styles = async (): Promise<string[]> => {
    const html = entry();
    const out: string[] = [];
    const styleOf = /(?:from|import)\s*["']([^"']+\.(?:css|scss|sass|less)(?:\?[^"']*)?)["']/g;
    for (const m of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
      if (/^https?:/.test(m[1]!)) continue;
      const code = await served(m[1]!).catch(() => "");
      // The entry's own styles, and those of what it mounts (`App.tsx` with its `App.css`).
      const inner = [...code.matchAll(/from\s*["'](\/(?!@|node_modules)[^"']+\.[jt]sx?(?:\?[^"']*)?)["']/g)].map((i) => i[1]!);
      for (const text of [code, ...(await Promise.all(inner.map((i) => served(i).catch(() => ""))))])
        for (const c of text.matchAll(styleOf)) {
          const href = new URL(c[1]!, at(m[1]!)).href;
          if (!out.includes(href)) out.push(href);
        }
    }
    return out;
  };

  /**
   * What an app without Vite looks like: the stylesheets on its first page as it serves them, and the classes its page
   * sets on `html` and `body` (its fonts).
   */
  const worn = async (own: string): Promise<{ links: string[]; html: string; body: string }> => {
    const res = await fetch(app!, { headers: { accept: "text/html" }, signal: AbortSignal.timeout(60_000) }).catch(() => null);
    const html = (await res?.text().catch(() => "")) ?? "";
    const links = [...html.matchAll(/<link\b[^>]*>/g)]
      .map((m) => m[0])
      .filter((l) => /\srel="stylesheet"/.test(l))
      .flatMap((l) => /\shref="([^"]+)"/.exec(l)?.[1]?.replace(/&amp;/g, "&") ?? []);
    return { links: links.map((l) => borrowed(own, new URL(l, res!.url).href)), html: classOf(html, "html"), body: classOf(html, "body") };
  };
  /** A file of the app's, through this page's own address: a font only loads from there. */
  const borrowed = (own: string, href: string) => (new URL(href).origin === app!.origin ? `${own}app?u=${encodeURIComponent(href)}` : href);
  const borrow = async (own: string, href: string, res: ServerResponse): Promise<void> => {
    if (!app || new URL(href).origin !== app.origin) return void res.writeHead(403).end();
    const got = await fetch(href, { redirect: "error" });
    const type = got.headers.get("content-type") ?? "application/octet-stream";
    res.writeHead(got.status, { "content-type": type, "cache-control": "no-store" });
    if (!type.startsWith("text/css")) return void res.end(Buffer.from(await got.arrayBuffer()));
    const css = await got.text();
    res.end(css.replace(/url\((["']?)(?!data:|#)([^"')]+)\1\)/g, (_, _q, u: string) => `url("${borrowed(own, new URL(u, href).href)}")`));
  };

  const server = createServer((req, res) => {
    // Only a page on this computer asks for it: a name that points here from elsewhere is refused.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "") || req.method !== "GET") {
      res.writeHead(403);
      return void res.end();
    }
    const url = new URL(req.url ?? "/", "http://x");
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const failed = () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    };
    const own = `http://${req.headers.host}/`;
    if (url.pathname === "/part")
      return void ready()
        .then(() => partFor(url.searchParams.get("id") ?? "", url.searchParams.has("plain")))
        .then(json, failed);
    if (url.pathname === "/app" && !vite) return void borrow(own, url.searchParams.get("u") ?? own, res).catch(failed);
    if (url.pathname !== "/") {
      res.writeHead(404);
      return void res.end();
    }
    const page = async () => {
      await ready();
      const [css, look, ...react] = await Promise.all([
        vite ? styles() : [],
        vite ? { links: [], html: classOf(entry(), "html"), body: classOf(entry(), "body") } : worn(own),
        ...["react", "react-dom/client"].map(async (s) => (await bundled(s)) ?? `/@id/${s}`),
      ]);
      return previewPage(base!.href, css, react, { ...look, vite });
    };
    page()
      // Without a bundler the editor is told so, and lists the parts by name.
      .catch(() => `<!doctype html><script>parent.postMessage({ type: "inspa-library", failed: true }, "*")</script>`)
      .then((html) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(html);
      }, failed);
  });
  let started: Promise<string | null> | undefined;
  return {
    url: () =>
      (started ??= new Promise((resolve) => {
        if (!app || (!vite && !drawsReact(opts.root))) return resolve(null);
        server.once("error", () => resolve(null));
        server.listen(0, "127.0.0.1", () => {
          server.unref();
          resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
        });
      })),
    close: () => {
      server.close();
      bundler?.stop();
    },
  };
}

/** The sizes and layout classes of core's library-examples.ts, as Tailwind has them. */
const EXAMPLE_CSS = [
  ...[44, 48, 56, 64, 72, 80].map((n) => `.w-${n}{width:${n / 4}rem}`),
  ...[5, 24, 28, 32].map((n) => `.h-${n}{height:${n / 4}rem}`),
  ".h-full{height:100%}.flex{display:flex}.items-center{align-items:center}.justify-center{justify-content:center}.gap-2{gap:.5rem}",
].join("");

/** What the page runs. Plain modules: it is served as it is written here. */
function previewPage(app: string, css: string[], react: string[], look: { links: string[]; html: string; body: string; vite: boolean }): string {
  const data = JSON.stringify({ app, css, react }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en" class="${look.html}"><head><meta charset="utf-8"><base href="${app.replace(/"/g, "&quot;")}"><title>Library</title>
<style>
/* What the examples ask for and an app's Tailwind only writes once a page uses it. Any rule of the app's wins. */
@layer inspa-examples{${EXAMPLE_CSS}}
html,body{margin:0!important;padding:0!important;min-height:0!important;overflow:hidden!important}
.ip-cell{background:var(--ip-ground,none);color:var(--ip-text,inherit);color-scheme:var(--ip-scheme,light)}
#cells{position:relative}
.ip-cell{position:absolute;overflow:hidden;contain:strict;display:flex;align-items:center;justify-content:center;border-radius:10px}
.ip-cell[data-dark]{${DARK}}
.ip-cell[data-free]{contain:none;overflow:visible;border-radius:0}
.ip-cell[data-bare]{contain:none;overflow:visible;border-radius:0;background:none}
.ip-fit{width:max-content;max-width:420px;flex:none;transform-origin:center;transform:translateZ(0)}
</style>
<style id="clear">html,body{background:transparent!important;color-scheme:light!important}</style>
${look.links.map((l) => `<link rel="stylesheet" href="${l}">`).join("\n")}</head>
<body class="${look.body}"><div id="cells"></div>
<script type="module">
const { app, css, react } = ${data};
// Next.js and webpack put process in every module; what they don't is left to fail as it would in the app.
${!look.vite ? 'window.process ??= { env: { NODE_ENV: "development" } };' : ""}
const url = (p) => new URL(p, app).href;
// The app's modules expect Vite's React refresh to be there before they load.
try {
  const r = await import(url("@react-refresh"));
  (r.injectIntoGlobalHook ?? r.default?.injectIntoGlobalHook)?.(window);
} catch {}
window.$RefreshReg$ = () => {};
window.$RefreshSig$ = () => (type) => type;
window.__vite_plugin_react_preamble_installed__ = true;
const tell = (m) => parent.postMessage({ type: "inspa-library", ...m }, "*");
// Vite packs a package the first time a part asks for it, and refuses what it had packed before (504); it also starts
// again after an install. A page keeps the modules that failed, so it starts over; its name outlives that, and counts.
const again = (most) => {
  const times = Number(window.name || 0);
  const packing = performance.getEntriesByType("resource").some((e) => e.responseStatus === 504);
  if (times > (packing ? 9 : most)) return false;
  window.name = String(times + 1);
  setTimeout(() => location.reload(), 300 * (times + 1));
  return true;
};
let React, Dom;
try {
  const [r, d] = await Promise.all([import(url(react[0])), import(url(react[1])), ...css.map((c) => import(c).catch(() => null))]);
  React = r.default ?? r; Dom = d.default ?? d;
} catch (e) {
  if (!again(9)) tell({ failed: true });
  throw e;
}
const pick = (m, name) => name === "*" ? m : name === "default" ? (m.default?.default ?? m.default ?? m) : (m[name] ?? m.default?.[name]);
const parts = new Map();
const load = (id, plain) => {
  const at = encodeURIComponent(id) + (plain ? "&plain" : "");
  if (!parts.has(at)) parts.set(at, (async () => {
    const p = await (await fetch(location.origin + "/part?id=" + at)).json();
    if (!p) return null;
    const names = {};
    await Promise.all([...(p.css ?? []).map((c) => import(c).catch(() => null)), ...[...p.imports, ...(p.self ? [p.self] : [])].map(async (i) => { names[i.local] = pick(await import(i.url), i.imported); })]);
    // With nothing but its own name inside.
    if (!p.code) return { unfilled: !!p.words, make: () => React.createElement(names[p.self.local], p.props, ...(p.words ? [p.words] : [])) };
    const keys = Object.keys(names);
    const make = new Function("h", "Fragment", ...keys, "return " + p.code);
    const [first, piece] = (p.target ?? "").split(".");
    const target = piece ? names[first]?.[piece] : names[first];
    // Props and words are for the part itself, which may have more round it.
    const set = (props, words) => (type, own, ...kids) => type === target ? React.createElement(type, { ...own, ...props }, ...(words !== undefined ? [words] : kids)) : React.createElement(type, own, ...kids);
    return { own: !!target, make: (props, words) => make(target ? set(props, words) : React.createElement, React.Fragment, ...keys.map((k) => names[k])) };
  })());
  return parts.get(at);
};
// What a part says when Vite packed React again between it and this page: they have one each.
const TWO_REACTS = /null \\(reading 'use|Invalid hook call/;
class Boundary extends React.Component {
  constructor(p) { super(p); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e) { if (TWO_REACTS.test(e?.message) && again(3)) return; console.debug("inspa preview", e); this.props.onFail(); }
  render() { return this.state.failed ? null : this.props.children; }
}
const forced = document.createElement("style");
// Every rule with :hover or :focus again, for an element marked as being in that state. Nested rules (how Tailwind
// writes them) are flattened first, each with its parent's selector and the conditions round it.
const flat = (rules, parent, conds, out) => {
  for (const r of rules) {
    if (r.selectorText !== undefined) {
      const sel = !parent ? r.selectorText : r.selectorText.includes("&") ? r.selectorText.replaceAll("&", ":is(" + parent + ")") : ":is(" + parent + ") " + r.selectorText;
      if (r.style.cssText) out.push([sel, r.style.cssText, conds]);
      flat(r.cssRules ?? [], sel, conds, out);
    } else if (r.style && parent && !r.cssRules) out.push([parent, r.style.cssText, conds]);
    else if (r.cssRules && !r.name) flat(r.cssRules, parent, r.conditionText ? [...conds, (r.media ? "@media " : "@supports ") + r.conditionText] : conds, out);
    else if (r.cssRules && r.constructor.name === "CSSLayerBlockRule") flat(r.cssRules, parent, conds, out);
  }
  return out;
};
const STATES = [["hover", /:hover(?![\\w-])/g], ["focus-visible", /:focus(?:-visible)?(?![\\w-])/g]];
const force = () => {
  const rules = [...document.styleSheets].filter((s) => s.ownerNode !== forced).flatMap((s) => { try { return flat(s.cssRules, "", [], []); } catch { return []; } });
  const css = STATES.flatMap(([name, re]) => rules.filter(([sel]) => sel.search(re) >= 0).map(([sel, body, conds]) =>
    conds.map((c) => c + "{").join("") + sel.replace(re, '[data-inspa-force="' + name + '"]') + "{" + body + "}" + "}".repeat(conds.length)));
  document.head.append(forced);
  forced.textContent = css.join("\\n");
};
const cells = new Map();
const host = document.getElementById("cells");
// An app that is dark by itself has light words: its parts stand on its own ground, not on the editor's light one.
const wasDark = document.documentElement.classList.contains("dark");
{
  const clear = document.getElementById("clear").sheet;
  clear.disabled = true;
  const [root, body] = [document.documentElement, document.body].map((e) => getComputedStyle(e));
  const fill = [body.backgroundColor, root.backgroundColor].find((c) => !/^(transparent|rgba\\(0, 0, 0, 0\\))$/.test(c)) ?? (root.colorScheme === "dark" ? "Canvas" : "");
  const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  pen.fillStyle = "white"; pen.fillRect(0, 0, 1, 1);
  if (fill === "Canvas") pen.fillStyle = "black"; else if (fill) pen.fillStyle = fill;
  pen.fillRect(0, 0, 1, 1);
  const [red, green, blue] = pen.getImageData(0, 0, 1, 1).data;
  const words = body.color;
  clear.disabled = false;
  if (red + green + blue < 300) {
    const { style } = document.documentElement;
    style.setProperty("--ip-ground", "rgb(" + [red, green, blue] + ")");
    style.setProperty("--ip-text", words);
    style.setProperty("--ip-scheme", "dark");
  }
}
const seen = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { seen.unobserve(e.target); cells.get(e.target.dataset.key)?.start(); } }, { rootMargin: "200px" });
const look = (el) => {
  const s = getComputedStyle(el);
  return { fill: s.backgroundColor, text: s.color, corner: s.borderTopLeftRadius, size: s.fontSize, weight: s.fontWeight, padding: s.paddingLeft };
};
function cell(key) {
  const box = Object.assign(document.createElement("div"), { className: "ip-cell" });
  const fit = Object.assign(document.createElement("div"), { className: "ip-fit" });
  box.dataset.key = key;
  box.append(fit); host.append(box); seen.observe(box);
  const root = Dom.createRoot(fit, { onCaughtError() {}, onRecoverableError() {} });
  let spec = null, on = false, said = "", n = 0, plain = false, unfilled = false, gone = false;
  // A use from a page that needs the page round it: the part itself, with its defaults, before giving up.
  const fail = () => { if (plain || !spec.id.includes("#")) { gone = true; return say("alone"); } plain = true; draw(); };
  const say = (status, extra) => { const m = JSON.stringify([status, extra]); if (m !== said) { said = m; tell({ key, status, ...extra }); } };
  const measure = (last) => {
    // Some libraries put their styles beside the part.
    const first = [...fit.children].find((c) => c.tagName !== "STYLE");
    // One as tall as the window is a page's frame: as tall as what is in it instead, or left out when that is as tall or nothing is.
    if (first && innerHeight > 200 && fit.offsetHeight >= innerHeight && !first.dataset.cut) {
      if (unfilled) return void (last === true && fail());
      first.dataset.cut = "";
      Object.assign(first.style, { height: "auto", minHeight: "0" });
    }
    // A part that fills the space it is given has no width of its own: it gets a page column's.
    if (!fit.style.width && first && (fit.offsetWidth < 48 || fit.offsetHeight > 3 * fit.offsetWidth) && !getComputedStyle(first).display.startsWith("inline")
      && !(fit.offsetWidth > 2 && first.getBoundingClientRect().height && fit.offsetHeight <= 3 * fit.offsetWidth)) fit.style.width = "320px";
    if (last === true && innerHeight > 200 && fit.offsetHeight >= innerHeight) return fail();
    const w = fit.offsetWidth, h = fit.offsetHeight;
    const target = fit.querySelector("[data-inspa-part]") ?? first;
    if (!on || !spec || gone) return;
    // A picture with none to show.
    if (last === true && target?.tagName === "IMG" && target.complete && !target.naturalWidth) return fail();
    // Bare: the part alone at the size its box asks for, as it would be on a page.
    const pad = spec.bare ? 0 : box.clientHeight < 60 ? 6 : 22;
    fit.style.transform = "scale(" + Math.min(spec.bare ? 9 : 1, (box.clientWidth - pad) / (w || 1), (box.clientHeight - pad) / (h || 1)) + ")";
    if (!target || w < 1 || h < 1) return void (last === true && fail());
    if (spec.state && spec.state !== "disabled") target.setAttribute("data-inspa-force", spec.state);
    else target.removeAttribute("data-inspa-force");
    say("drawn", { look: look(target), width: w, height: h });
  };
  const sizes = new ResizeObserver(() => measure());
  sizes.observe(fit);
  const draw = async () => {
    if (!on || !spec) return;
    const mine = ++n, s = spec;
    let p;
    try { p = await load(s.id, plain); } catch (e) { if (/fetch|import/i.test(e.message) && again(2)) return; console.debug("inspa preview", s.id, e); p = null; }
    if (mine !== n) return;
    // Drawn after all while its plain form was asked for: a slow start, not a part that needs its page.
    if (!p && fit.offsetWidth && fit.offsetHeight) return measure();
    if (!p) return fail();
    unfilled = !!p.unfilled;
    let el;
    const props = { ...s.props, ...(s.state === "disabled" ? { disabled: true } : {}) };
    try { el = p.make(props, s.words); } catch { return fail(); }
    if (!p.own) el = React.cloneElement(el, props, ...(s.words !== undefined ? [s.words] : []));
    root.render(React.createElement(Boundary, { key: JSON.stringify([s.id, s.props, plain]), onFail: fail }, el));
    setTimeout(() => { force(); measure(); }, 60);
    // Pictures and fonts arrive later; a part that is still nothing by then draws nothing alone.
    setTimeout(() => mine === n && measure(!!fit.firstElementChild), 1200);
    setTimeout(() => mine === n && measure(true), 4000);
  };
  return {
    set(next) {
      Object.assign(box.style, { left: next.x + "px", top: next.y + "px", width: next.w + "px", height: next.h + "px", visibility: next.away ? "hidden" : "" });
      box.toggleAttribute("data-dark", !!next.dark); box.toggleAttribute("data-free", !!next.free); box.toggleAttribute("data-bare", !!next.bare);
      // What opens over the page is put on the page itself, so there the whole page is dark.
      const all = document.documentElement;
      for (const e of next.free ? [box, all] : [box]) e.classList.toggle("dark", !!next.dark || (e === all && wasDark));
      if (next.free) next.dark ? (all.dataset.theme = "dark") : delete all.dataset.theme;
      const { x, y, w, h, dark, away, free, ...rest } = next;
      const same = spec && JSON.stringify(spec) === JSON.stringify(rest);
      spec = rest;
      if (same) measure(); else { plain = gone = false; draw(); }
    },
    start() { on = true; draw(); },
    end() { n++; seen.unobserve(box); sizes.disconnect(); root.unmount(); box.remove(); },
  };
}
// A part that can be used is not a way out of its preview.
addEventListener("click", (e) => { if (e.target.closest?.("a[href]")) e.preventDefault(); }, true);
addEventListener("submit", (e) => e.preventDefault(), true);
addEventListener("message", (e) => {
  if (e.source !== parent || e.data?.type !== "inspa-library") return;
  const next = new Map(e.data.cells.map((c) => [c.key, c]));
  for (const [k, c] of cells) if (!next.has(k)) { c.end(); cells.delete(k); }
  for (const [k, { key, ...c }] of next) { if (!cells.has(k)) cells.set(k, cell(k)); cells.get(k).set(c); }
  host.style.height = e.data.height + "px";
});
tell({ ready: true });
</script></body></html>`;
}
