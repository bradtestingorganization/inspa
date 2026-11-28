// @vitest-environment jsdom
/**
 * After a hot update, a runtime source location is either right for the file as it is now, or it
 * is not on the page (#1422). Never the old one.
 *
 * The whole overlay on real React development builds (the repo's React 19, and the pinned React
 * 18.3.1), with the page put together as the local proxy does it: the capture first, React after
 * it, `window.__INSPA__.sourceRev` naming the proxy's version service, which `fetch` answers
 * here from `disk`.
 *
 * A hot update is made the way Fast Refresh makes one: the components keep their identity and
 * their state, their bodies are replaced by a new version of the module (evaluated under a new
 * URL, with every JSX call further down), the file's text changes, and react-refresh's
 * call to the renderer's `scheduleRefresh` is made before the render.
 *
 * The shapes are the ones that do NOT get drawn again by such an update:
 *   - an element kept in state, and one kept in a ref;
 *   - the `<Tile />` of a `memo` component in another file, which skips its render;
 * next to ones that do (a plain element, a component's root).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { STALE_NOTICE, STALE_RELOAD_LABEL } from "../src/overlay/features/runtime-source.js";
import type { OverlayToUiMessage } from "../src/overlay/protocol.js";
import { hashSource, installCapture, setSourceVersions, sourceMark, type Capture } from "../src/overlay/runtime-source/index.js";
import { loadReact19 } from "../src/overlay/runtime-source/test/react19.mjs";
import { clearBundlerGlobals } from "../src/overlay/runtime-source/test/page-globals.js";

const ROOT = "/Users/dev/app";
const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const w = window as unknown as Record<string, unknown>;
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "overlay", "runtime-source", "test", "fixtures", "react-18.3.1");

type Props = Record<string, unknown>;
type JsxDEV = (type: unknown, props: Props, key?: string, isStatic?: boolean, source?: unknown, self?: unknown) => unknown;
interface ReactLike {
  useState<T>(initial: T): [T, (next: T) => void];
  useRef<T>(initial: T): { current: T };
  memo<T>(component: T): T;
}
interface Parts {
  Pair(): unknown;
  Limits(): unknown;
}

let overlay: OverlayHandle | undefined;
let messages: OverlayToUiMessage[] = [];
let unmount: (() => void) | undefined;
/** The project's files as the proxy would read them: file → text. */
let disk: Record<string, string> = {};
/** The dev server's modules: URL → text. */
let served: Record<string, string> = {};
let asked: string[] = [];
let page = 0;

// A capture of another file's test must not be replayed here, nor this one's there (`isolate: false`).
beforeEach(() => clearBundlerGlobals());

afterEach(() => {
  clearBundlerGlobals();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  unmount?.();
  unmount = undefined;
  overlay?.destroy();
  overlay = undefined;
  setSourceVersions(window, null);
  for (const key of [HOOK, "__INSPA__", "__INSPA_R19__", "React", "ReactDOM"]) delete w[key];
  document.body.innerHTML = "";
});

function stubFetch(): void {
  vi.stubGlobal("fetch", async (input: string) => {
    const url = String(input);
    asked.push(url);
    if (url.startsWith("/__inspa/rev?")) {
      const revs: Record<string, string | null> = {};
      for (const file of new URLSearchParams(url.split("?")[1]).getAll("f")) revs[file] = file in disk ? hashSource(disk[file]!) : null;
      return { ok: true, json: async () => ({ revs }), text: async () => JSON.stringify({ revs }) };
    }
    return { ok: url in served, text: async () => served[url] ?? "", json: async () => ({}) };
  });
}

const attr = (selector: string, name: string) => document.querySelector(selector)?.getAttribute(`data-inspa-${name}`) ?? null;
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 5));
};
const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
const over = (selector: string) => document.querySelector(selector)!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
const staleNotice = () => document.querySelector<HTMLElement>(`[data-inspa-overlay="stale"]`);
/** How many `inspa:select` a click on `selector` posts: 0 when the element cannot be selected. */
const selects = (selector: string): number => {
  const before = messages.filter((m) => m.type === "inspa:select").length;
  document.querySelector(selector)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  return messages.filter((m) => m.type === "inspa:select").length - before;
};
const select = (selector: string) => {
  document.querySelector(selector)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  return messages.filter((m) => m.type === "inspa:select").at(-1) as (OverlayToUiMessage & { src?: string; usage?: string; rev?: Record<string, string> }) | undefined;
};
/** What react-refresh does before React renders a hot update: ask every renderer to schedule the refresh. */
function signalRefresh(): void {
  const hook = w[HOOK] as { renderers: Map<number, { scheduleRefresh?: (root: unknown, update: unknown) => void }> };
  for (const renderer of hook.renderers.values()) renderer.scheduleRefresh?.({}, { staleFamilies: new Set(), updatedFamilies: new Set() });
}

// ── React 19: locations come from each element's own stack and its module's source map ──

/** `src/App.tsx` as a module: version 2 is version 1 with one line added at the top (an import, say). */
const appModule = (version: 1 | 2) =>
  [
    ...(version === 2 ? [`// a line added by the hot update`] : []),
    `(function (jsxDEV, React, Tile) {`,
    `  function Limits() {`,
    `    const [held] = React.useState(jsxDEV("var", { id: "held", children: "kept in state" }));`,
    `    const ref = React.useRef(jsxDEV("cite", { id: "ref", children: "kept in a ref" }));`,
    `    return jsxDEV("section", {`,
    `      id: "limits",`,
    `      children: [held, ref.current, jsxDEV("b", { id: "fresh", children: "drawn again" }, "fresh")],`,
    `    });`,
    `  }`,
    `  function Pair() {`,
    `    return jsxDEV("div", {`,
    `      id: "pair",`,
    `      children: [`,
    `        jsxDEV(Tile, { title: "first card" }, "first"),`,
    `        jsxDEV(Tile, { title: "second card" }, "second"),`,
    `      ],`,
    `    });`,
    `  }`,
    `  return { Limits, Pair };`,
    `})`,
  ].join("\n");
const TILE_MODULE = [`(function (jsxDEV, React) {`, `  return React.memo(function Tile(props) {`, `    return jsxDEV("address", { "data-title": props.title, children: props.title });`, `  });`, `})`].join("\n");

/** The module as a dev server sends it: its code, then a map that sends line N to line N of `source`, with the source's text. */
function withMap(code: string, source: string): string {
  const mappings = ["AAAA", ...code.split("\n").slice(1).map(() => "AACA")].join(";");
  const map = JSON.stringify({ version: 3, sources: [source], sourcesContent: [code], mappings });
  return `${code}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString("base64")}`;
}
const lineIn = (code: string, text: string) => code.split("\n").findIndex((line) => line.includes(text)) + 1;

describe("React 19: after a hot update a location is right or absent", () => {
  function open() {
    const base = `http://localhost:5173/p${++page}/src`;
    const v1 = appModule(1);
    disk = { [`p${page}/src/App.tsx`]: v1, [`p${page}/src/Tile.tsx`]: TILE_MODULE };
    served = { [`${base}/App.tsx`]: withMap(v1, "App.tsx"), [`${base}/Tile.tsx`]: withMap(TILE_MODULE, "Tile.tsx") };
    asked = [];
    stubFetch();
    const capture = installCapture(window);
    w.__INSPA__ = { version: 1, root: ROOT, runtimeSource: true, sourceRev: "/__inspa/rev" };
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), storage: null });
    const lib = loadReact19(w[HOOK]);
    capture.wrap(lib.runtime, "vite");
    const jsxDEV = lib.runtime.jsxDEV as JsxDEV;
    const evaluate = <T>(code: string, url: string, ...args: unknown[]) => (vm.runInThisContext(code, { filename: url }) as (...a: unknown[]) => T)(jsxDEV, lib.React, ...args);
    const Tile = evaluate<unknown>(TILE_MODULE, `${base}/Tile.tsx`);
    /** The module version in use. The components below keep their identity across versions, as Fast Refresh keeps them. */
    let parts = evaluate<Parts>(v1, `${base}/App.tsx`, Tile);
    const Pair = () => parts.Pair();
    const Limits = () => parts.Limits();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = lib.client.createRoot(container);
    const render = () => lib.ReactDOM.flushSync(() => root.render(jsxDEV("main", { id: "main", children: [jsxDEV(Pair, {}, "pair"), jsxDEV(Limits, {}, "limits")] })));
    render();
    unmount = () => lib.ReactDOM.flushSync(() => root.unmount());
    const file = `p${page}/src/App.tsx`;
    const tile = `p${page}/src/Tile.tsx`;
    return {
      capture,
      file,
      tile,
      render,
      /** The module is replaced, the file's text is the new one, react-refresh signals, React renders. */
      hotUpdate() {
        const v2 = appModule(2);
        disk[file] = v2;
        served[`${base}/App.tsx?t=2`] = withMap(v2, "App.tsx");
        parts = evaluate<Parts>(v2, `${base}/App.tsx?t=2`, Tile);
        signalRefresh();
      },
    };
  }

  it("the control: before any update every shape has the build plugin's location", async () => {
    const { file, tile } = open();
    await settle();
    const v1 = appModule(1);
    expect(attr("#held", "src")).toBe(`${file}:${lineIn(v1, `jsxDEV("var"`)}:1`);
    expect(attr("#ref", "src")).toBe(`${file}:${lineIn(v1, `jsxDEV("cite"`)}:1`);
    expect(attr("#fresh", "src")).toBe(`${file}:${lineIn(v1, `jsxDEV("section"`) + 2}:1`);
    expect(attr(`[data-title="first card"]`, "src")).toBe(`${tile}:3:1`);
    expect(attr(`[data-title="first card"]`, "usage")).toBe(`${file}:${lineIn(v1, `title: "first card"`)}:1`);
    expect(attr(`[data-title="second card"]`, "usage")).toBe(`${file}:${lineIn(v1, `title: "second card"`)}:1`);
    expect(document.querySelector("[data-inspa-stale]")).toBeNull();
    overlay!.setMode(true);
    expect(select("#fresh")?.rev).toEqual({ [file]: hashSource(v1) });
    expect(select(`[data-title="second card"]`)?.rev).toEqual({ [tile]: hashSource(TILE_MODULE), [file]: hashSource(v1) });
  });

  it("at the hot update the stamps of every file come off at once, before React renders it", async () => {
    const { hotUpdate } = open();
    await settle();
    expect(document.querySelectorAll("[data-inspa-src]").length).toBeGreaterThan(5);
    hotUpdate();
    // Not a turn later: now. Nothing on the page claims a location while the files' versions are unknown.
    expect(document.querySelectorAll("[data-inspa-src]").length).toBe(0);
    expect(document.querySelectorAll("[data-inspa-usage]").length).toBe(0);
  });

  it("drawn again: the new location. Kept in state or a ref: no location. A memo that skipped: no usage", async () => {
    const { file, tile, hotUpdate, render } = open();
    await settle();
    const second = `[data-title="second card"]`;
    const staleUsage = attr(second, "usage");
    const staleHeld = attr("#held", "src");
    hotUpdate();
    render();
    await settle();
    const v2 = appModule(2);

    // Drawn again by the update: they follow it.
    expect(attr("#fresh", "src")).toBe(`${file}:${lineIn(v2, `jsxDEV("section"`) + 2}:1`);
    expect(attr("#limits", "src")).toBe(`${file}:${lineIn(v2, `jsxDEV("section"`)}:1`);
    expect(attr("#pair", "src")).toBe(`${file}:${lineIn(v2, `jsxDEV("div"`)}:1`);

    // Kept in state and in a ref: the same elements, made by the old text. No stamp at all, and a mark that says why.
    for (const kept of ["#held", "#ref"]) {
      expect([kept, attr(kept, "src"), attr(kept, "component"), attr(kept, "usage")]).toEqual([kept, null, null, null]);
      expect(attr(kept, "stale")).toBe("src");
    }
    expect(staleHeld).not.toBeNull();
    expect(document.body.innerHTML).not.toContain(staleHeld!);

    // The memo tiles did not render: their own file is unchanged (still right), their call sites are of the old text.
    for (const title of ["first card", "second card"]) {
      const sel = `[data-title="${title}"]`;
      expect(attr(sel, "src")).toBe(`${tile}:3:1`);
      expect(attr(sel, "usage")).toBeNull();
      expect(attr(sel, "stale")).toBe("usage");
    }
    // The old usage of the second card is, in the new text, the first card's line: it must be nowhere.
    expect(staleUsage).toBe(`${file}:${lineIn(v2, `title: "first card"`)}:1`);
    expect(document.body.innerHTML).not.toContain(staleUsage!);

    // A click on a kept element selects nothing, never what is around it (#1611); on a tile, the tile without a call site.
    overlay!.setMode(true);
    expect(selects("#held")).toBe(0);
    const picked = select(second);
    expect(picked).toMatchObject({ src: `${tile}:3:1` });
    expect(picked).not.toHaveProperty("usage");
    expect(picked?.rev).toEqual({ [tile]: hashSource(TILE_MODULE) });
    expect(select("#fresh")?.rev).toEqual({ [file]: hashSource(v2) });
  });

  it("pointing at one says why and offers the reload; the notice goes when nothing is out of date", async () => {
    const { hotUpdate, render } = open();
    await settle();
    hotUpdate();
    render();
    await settle();
    // Select mode off: the app is being used. Nothing is said.
    over("#held");
    await frame();
    expect(staleNotice()?.style.display ?? "none").toBe("none");

    overlay!.setMode(true);
    over("#fresh");
    await frame();
    expect(staleNotice()?.style.display ?? "none").toBe("none");
    over("#held");
    await frame();
    expect(staleNotice()!.style.display).toBe("block");
    expect(staleNotice()!.textContent).toContain(STALE_NOTICE.src);
    const reload = staleNotice()!.querySelector<HTMLButtonElement>(`button[data-inspa-overlay="stale-reload"]`)!;
    expect(reload.textContent).toBe(STALE_RELOAD_LABEL);
    expect(reload.style.pointerEvents).toBe("auto");
    over(`[data-title="second card"]`);
    await frame();
    expect(staleNotice()!.textContent).toContain(STALE_NOTICE.usage);
    overlay!.setMode(false);
    await frame();
    expect(staleNotice()!.style.display).toBe("none");
  });

  it("a second update that only touches another file leaves right locations on, and the kept ones stay off", async () => {
    const { file, hotUpdate, render } = open();
    await settle();
    hotUpdate();
    render();
    await settle();
    const fresh = attr("#fresh", "src");
    signalRefresh(); // an update somewhere else: no file of these elements changed
    expect(attr("#fresh", "src")).toBeNull();
    render();
    await settle();
    expect(attr("#fresh", "src")).toBe(fresh);
    expect(fresh).toContain(file);
    expect(attr("#held", "src")).toBeNull();
    expect(attr("#held", "stale")).toBe("src");
  });

  it("a file the page is behind on (saved, no hot update yet): the stamps stay, and the selection's rev is the old text's", async () => {
    const { file } = open();
    await settle();
    overlay!.setMode(true);
    disk[file] = appModule(2); // saved; the hot update has not arrived
    const picked = select("#fresh");
    // The page cannot know. What it sends is the identity of the text it checked: the server compares it with the file.
    expect(picked?.rev).toEqual({ [file]: hashSource(appModule(1)) });
    expect(picked!.rev![file]).not.toBe(hashSource(disk[file]!));
  });
});

// ── React 18: locations are the numbers compiled into each jsxDEV call ──

function loadReact18() {
  const umd = (code: string) => new Function("exports", "module", "define", "require", code).call(window, undefined, undefined, undefined, undefined);
  umd(readFileSync(join(FIXTURES, "react.development.js"), "utf8"));
  umd(readFileSync(join(FIXTURES, "react-dom.development.js"), "utf8"));
  const runtime: { jsxDEV?: JsxDEV } = {};
  const globals = w as unknown as { React: ReactLike & { version: string }; ReactDOM: { createRoot(el: Element): { render(e: unknown): void; unmount(): void }; flushSync(fn: () => void): void } };
  new Function("exports", "module", "require", readFileSync(join(FIXTURES, "react-jsx-dev-runtime.development.js"), "utf8")).call(window, runtime, { exports: runtime }, () => globals.React);
  return { React: globals.React, ReactDOM: globals.ReactDOM, runtime: runtime as { jsxDEV: JsxDEV } };
}

describe("React 18: after a hot update a location is right or absent", () => {
  /** Lines of each JSX element in version 1 of src/App.tsx; version 2 has one line added at the top. */
  const LINES = { held: 3, ref: 4, section: 5, fresh: 7, name: 8, role: 9, pair: 11, first: 14, second: 15 };
  /** A source file: each given line holds one JSX tag at column 7, the rest are blank. */
  const fileText = (tags: Record<number, string>, added = 0) => {
    const last = Math.max(...Object.keys(tags).map(Number));
    const lines = Array.from({ length: last }, (_, i) => (tags[i + 1] ? `      ${tags[i + 1]}` : ""));
    return [...Array.from({ length: added }, () => `import { useId } from "react";`), ...lines, ""].join("\n");
  };
  const APP_TEXT = (added: number) =>
    fileText(
      {
        [LINES.held]: `<var id="held">kept in state</var>`,
        [LINES.ref]: `<cite id="ref">kept in a ref</cite>`,
        [LINES.section]: `<section id="limits">`,
        [LINES.fresh]: `<b id="fresh">drawn again</b>`,
        [LINES.name]: `<i className="lede">Name</i>`,
        [LINES.role]: `<i className="lede">Role</i>`,
        [LINES.pair]: `<div id="pair">`,
        [LINES.first]: `<Tile title="first card" />`,
        [LINES.second]: `<Tile title="second card" />`,
      },
      added,
    );
  const TILE_TEXT = fileText({ 3: `<address>{title}</address>` });
  const MAIN_TEXT = fileText({ 4: `<main id="main">`, 5: `<Pair />`, 6: `<Limits />` });

  // The modules as a JSX development transform compiles them: `jsxDEV` is read off the runtime once,
  // when the module is evaluated, and every call carries its { fileName, lineNumber, columnNumber }.
  const APP_CODE = `(function (runtime, React, Tile, at, L, shift) {
  const jsxDEV = runtime.jsxDEV;
  return {
    Limits() {
      const [held] = React.useState(jsxDEV("var", { id: "held", children: "kept in state" }, undefined, false, at(L.held + shift)));
      const ref = React.useRef(jsxDEV("cite", { id: "ref", children: "kept in a ref" }, undefined, false, at(L.ref + shift)));
      // Two FUNCTIONS kept in state, on adjacent lines, each making an element whenever it is called.
      const [name] = React.useState(() => () => jsxDEV("i", { id: "name", className: "lede", children: "Name" }, "name", false, at(L.name + shift)));
      const [role] = React.useState(() => () => jsxDEV("i", { id: "role", className: "lede", children: "Role" }, "role", false, at(L.role + shift)));
      return jsxDEV("section", { id: "limits", children: [held, ref.current, jsxDEV("b", { id: "fresh", children: "drawn again" }, "fresh", false, at(L.fresh + shift)), name(), role()] }, undefined, true, at(L.section + shift));
    },
    Pair() {
      return jsxDEV("div", { id: "pair", children: [jsxDEV(Tile, { title: "first card" }, "first", false, at(L.first + shift)), jsxDEV(Tile, { title: "second card" }, "second", false, at(L.second + shift))] }, undefined, true, at(L.pair + shift));
    },
  };
})`;
  const TILE_CODE = `(function (runtime, React, at) {
  const jsxDEV = runtime.jsxDEV;
  return React.memo(function Tile(props) {
    return jsxDEV("address", { "data-title": props.title, children: props.title }, undefined, false, at(3));
  });
})`;
  const MAIN_CODE = `(function (runtime, at, Pair, Limits) {
  const jsxDEV = runtime.jsxDEV;
  return () => jsxDEV("main", { id: "main", children: [jsxDEV(Pair, {}, "pair", false, at(5)), jsxDEV(Limits, {}, "limits", false, at(6))] }, undefined, true, at(4));
})`;
  /** A module as the dev server sends it: its code and a map that carries the text it was compiled from. */
  const moduleWith = (code: string, source: string, text: string) =>
    `${code}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify({ version: 3, sources: [source], sourcesContent: [text], mappings: "AAAA" })).toString("base64")}`;

  function open(options: { capture: boolean }) {
    const dir = `r18-${++page}/src`;
    const base = `http://localhost:5173/${dir}`;
    const FILE = `${dir}/App.tsx`;
    const TILE = `${dir}/Tile.tsx`;
    const MAIN = `${dir}/main.tsx`;
    disk = { [FILE]: APP_TEXT(0), [TILE]: TILE_TEXT, [MAIN]: MAIN_TEXT };
    served = { [`${base}/App.tsx`]: moduleWith(APP_CODE, "App.tsx", APP_TEXT(0)), [`${base}/Tile.tsx`]: moduleWith(TILE_CODE, "Tile.tsx", TILE_TEXT), [`${base}/main.tsx`]: moduleWith(MAIN_CODE, "main.tsx", MAIN_TEXT) };
    asked = [];
    stubFetch();
    const capture: Capture | null = options.capture ? installCapture(window) : null;
    w.__INSPA__ = { version: 1, root: ROOT, runtimeSource: true, sourceRev: "/__inspa/rev" };
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), storage: null });
    const lib = loadReact18();
    capture?.wrap(lib.runtime, "vite");
    const at = (file: string) => (lineNumber: number) => ({ fileName: `${ROOT}/${file}`, lineNumber, columnNumber: 7 });
    const evaluate = <T>(code: string, url: string, ...args: unknown[]) => (vm.runInThisContext(code, { filename: url }) as (...a: unknown[]) => T)(lib.runtime, ...args);
    const Tile = evaluate<unknown>(TILE_CODE, `${base}/Tile.tsx`, lib.React, at(TILE));
    let parts = evaluate<Parts>(APP_CODE, `${base}/App.tsx`, lib.React, Tile, at(FILE), LINES, 0);
    const Pair = () => parts.Pair();
    const Limits = () => parts.Limits();
    const main = evaluate<() => unknown>(MAIN_CODE, `${base}/main.tsx`, at(MAIN), Pair, Limits);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = lib.ReactDOM.createRoot(container);
    const render = () => lib.ReactDOM.flushSync(() => root.render(main()));
    render();
    unmount = () => lib.ReactDOM.flushSync(() => root.unmount());
    return {
      FILE,
      TILE,
      render,
      /** One line is added at the top of src/App.tsx: the module is replaced, react-refresh signals. */
      hotUpdate() {
        disk[FILE] = APP_TEXT(1);
        served[`${base}/App.tsx?t=2`] = moduleWith(APP_CODE, "App.tsx", APP_TEXT(1));
        parts = evaluate<Parts>(APP_CODE, `${base}/App.tsx?t=2`, lib.React, Tile, at(FILE), LINES, 1);
        signalRefresh();
      },
    };
  }

  it("with the proxy's capture: drawn again follows, kept in state or a ref has no location, a memo's usage follows", async () => {
    const { FILE, TILE, hotUpdate, render } = open({ capture: true });
    await settle();
    expect(attr("#held", "src")).toBe(`${FILE}:${LINES.held}:7`);
    expect(attr("#fresh", "src")).toBe(`${FILE}:${LINES.fresh}:7`);
    expect(attr("#role", "src")).toBe(`${FILE}:${LINES.role}:7`);
    expect(attr(`[data-title="second card"]`, "usage")).toBe(`${FILE}:${LINES.second}:7`);

    hotUpdate();
    expect(document.querySelectorAll("[data-inspa-src]").length).toBe(0); // at once
    render();
    await settle();
    expect(attr("#fresh", "src")).toBe(`${FILE}:${LINES.fresh + 1}:7`);
    expect(attr("#limits", "src")).toBe(`${FILE}:${LINES.section + 1}:7`);
    for (const kept of ["#held", "#ref"]) {
      expect([kept, attr(kept, "src")]).toEqual([kept, null]);
      expect(attr(kept, "stale")).toBe("src");
    }
    // React 18 writes the new source on a fiber it reuses, also when the memo then skips its render:
    // the usage is the new line, read from the copy of the fiber that is in the page.
    expect(attr(`[data-title="first card"]`, "usage")).toBe(`${FILE}:${LINES.first + 1}:7`);
    expect(attr(`[data-title="second card"]`, "usage")).toBe(`${FILE}:${LINES.second + 1}:7`);
    expect(attr(`[data-title="second card"]`, "src")).toBe(`${TILE}:3:7`);
    overlay!.setMode(true);
    const picked = select("#fresh") as { rev?: Record<string, string>; mark?: { tag: string; text: string } };
    expect(picked.rev).toEqual({ [FILE]: hashSource(APP_TEXT(1)) });
    // The mark: the tag written there, and the identity of the 64 characters of source from its `<` on.
    const from = APP_TEXT(1).indexOf(`<b id="fresh">`);
    expect(picked.mark).toEqual({ tag: "b", text: hashSource(APP_TEXT(1).slice(from, from + 64)) });
    expect(picked.mark).toEqual(sourceMark(APP_TEXT(1), LINES.fresh + 1, 7));

    // More renders of the same version change nothing.
    render();
    await settle();
    expect(attr("#held", "src")).toBeNull();
    expect(attr(`[data-title="second card"]`, "usage")).toBe(`${FILE}:${LINES.second + 1}:7`);
  });

  it("QA defect A: a FUNCTION kept in state makes new elements with the old numbers; they get no location", async () => {
    const { FILE, hotUpdate, render } = open({ capture: true });
    await settle();
    expect(attr("#name", "src")).toBe(`${FILE}:${LINES.name}:7`);
    expect(attr("#role", "src")).toBe(`${FILE}:${LINES.role}:7`);
    const roleBefore = attr("#role", "src")!;
    hotUpdate();
    render();
    await settle();
    // The functions are the old version's: each call makes a NEW element, compiled with the old line.
    // In the new text "Role" is one line down, and its old line is "Name". Neither may claim a location.
    expect(roleBefore).toBe(`${FILE}:${LINES.name + 1}:7`); // what "Name" is at now
    for (const made of ["#name", "#role"]) {
      expect([made, attr(made, "src"), attr(made, "stale")]).toEqual([made, null, "src"]);
    }
    // Render again and again: they are made anew each time, and are still the old code's.
    render();
    render();
    await settle();
    expect([attr("#role", "src"), attr("#role", "stale")]).toEqual([null, "src"]);
    expect(document.querySelectorAll(`[data-inspa-src="${roleBefore}"]`).length).toBe(0);
    overlay!.setMode(true);
    expect(selects("#role")).toBe(0); // not selectable, and never what is around it (#1611)
    over("#role");
    await frame();
    expect(staleNotice()!.textContent).toContain(STALE_NOTICE.src);
  });

  it("a state change is not a hot update: nothing goes out of date", async () => {
    const { FILE, render } = open({ capture: true });
    await settle();
    render();
    render();
    await settle();
    expect(attr("#held", "src")).toBe(`${FILE}:${LINES.held}:7`);
    expect(attr("#role", "src")).toBe(`${FILE}:${LINES.role}:7`);
    expect(document.querySelector("[data-inspa-stale]")).toBeNull();
  });

  it("when the code that made an element is not known, a file that changed gets no locations at all until a reload", async () => {
    // No capture: the page's bundler is not one whose runtime the proxy wraps.
    const { FILE, TILE, hotUpdate, render } = open({ capture: false });
    await settle();
    expect(attr("#fresh", "src")).toBe(`${FILE}:${LINES.fresh}:7`);
    expect(attr("#role", "src")).toBe(`${FILE}:${LINES.role}:7`);
    hotUpdate(); // nothing hears it: there is no capture
    render();
    await settle();
    // The page does not know. Its stamps for the file are the new render's, and the selection says which text it checked ...
    overlay!.setMode(true);
    const picked = select("#fresh") as { rev?: Record<string, string> };
    // ... which is the text from before: the server compares it with the file and refuses.
    expect(picked.rev?.[FILE]).toBe(hashSource(APP_TEXT(0)));
    expect(picked.rev?.[FILE]).not.toBe(hashSource(disk[FILE]!));
    expect(attr(`[data-title="first card"]`, "src")).toBe(`${TILE}:3:7`);
  });
});
