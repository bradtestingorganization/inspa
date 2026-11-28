// @vitest-environment jsdom
/**
 * The overlay turns the runtime source lookup on by itself (#1420, src/overlay/features/runtime-source.ts):
 * pages of the build plugin are left alone, pages without stamps get them from React 18's fibers, and a
 * page that cannot be stamped (React 19 until #1422) says so once.
 *
 * React 18 is the pinned development build under src/overlay/runtime-source/test/fixtures (see
 * react18-real.test.ts next to it); React 19 is the repo's own. Elements are made the way the JSX dev
 * transform compiles them: `jsxDEV(type, props, key, isStatic, { fileName, lineNumber, columnNumber }, this)`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { NO_REACT_AFTER_MS, whyNoSource } from "../src/overlay/features/runtime-source.js";
import type { OverlayToUiMessage, SourceMessage } from "../src/overlay/protocol.js";
import { reactMajor } from "../src/overlay/runtime-source/index.js";

const ROOT = "/Users/dev/app";
const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "overlay", "runtime-source", "test", "fixtures", "react-18.3.1");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");

type Props = Record<string, unknown>;
type JsxDEV = (type: unknown, props: Props, key: string | undefined, isStatic: boolean, source: { fileName: string; lineNumber: number; columnNumber: number }, self: unknown) => unknown;
interface Lib {
  version: string;
  jsxDEV: JsxDEV;
  createRoot(container: Element): { render(element: unknown): void; unmount(): void };
  flushSync(fn: () => void): void;
}

/** A fresh React 18.3.1 on this window, as two <script> tags give it. ReactDOM looks for the DevTools hook right here. */
function loadReact18(): Lib {
  const w = window as unknown as { React?: { version: string }; ReactDOM?: Pick<Lib, "createRoot" | "flushSync"> };
  delete w.React;
  delete w.ReactDOM;
  const umd = (code: string) => new Function("exports", "module", "define", "require", code).call(window, undefined, undefined, undefined, undefined);
  umd(fixture("react.development.js"));
  umd(fixture("react-dom.development.js"));
  const jsxRuntime: { jsxDEV?: JsxDEV } = {};
  new Function("exports", "module", "require", fixture("react-jsx-dev-runtime.development.js")).call(window, jsxRuntime, { exports: jsxRuntime }, () => w.React);
  return { version: w.React!.version, jsxDEV: jsxRuntime.jsxDEV!, createRoot: w.ReactDOM!.createRoot, flushSync: w.ReactDOM!.flushSync };
}

/** The repo's own React (19): a development build, which has no `_debugSource`. */
async function loadReact19(): Promise<Lib> {
  const React = await import("react");
  const client = await import("react-dom/client");
  const dom = await import("react-dom");
  const runtime = (await import("react/jsx-dev-runtime")) as unknown as { jsxDEV: JsxDEV };
  return { version: React.version, jsxDEV: runtime.jsxDEV, createRoot: client.createRoot as Lib["createRoot"], flushSync: dom.flushSync };
}

const at = (file: string, lineNumber: number, columnNumber: number) => ({ fileName: `${ROOT}/${file}`, lineNumber, columnNumber });

/**
 *   src/main.tsx     root.render(<App />)                                   line 5
 *   src/App.tsx      function App() { return <main><h1 id="title">Invoices</h1><Pay /></main> }   lines 6, 7, 8
 *   src/ui/Pay.tsx   function Pay() { return <button id="pay">Pay</button> }                      line 3
 */
function appElement({ jsxDEV }: Lib): unknown {
  function Pay(this: unknown) {
    return jsxDEV("button", { id: "pay", children: "Pay" }, undefined, false, at("src/ui/Pay.tsx", 3, 10), this);
  }
  function App(this: unknown) {
    return jsxDEV(
      "main",
      {
        children: [
          jsxDEV("h1", { id: "title", children: "Invoices" }, undefined, false, at("src/App.tsx", 7, 7), this),
          jsxDEV(Pay, {}, undefined, false, at("src/App.tsx", 8, 7), this),
        ],
      },
      undefined,
      true,
      at("src/App.tsx", 6, 12),
      this,
    );
  }
  return jsxDEV(App, {}, undefined, false, at("src/main.tsx", 5, 13), undefined);
}

let overlay: OverlayHandle | undefined;
let messages: OverlayToUiMessage[] = [];
let unmount: (() => void) | undefined;

function install(meta?: Record<string, unknown>): OverlayHandle {
  if (meta) (window as unknown as Record<string, unknown>).__INSPA__ = meta;
  messages = [];
  overlay = installOverlay({ post: (m) => messages.push(m), storage: null });
  return overlay;
}

function mount(lib: Lib): void {
  const container = document.createElement("div");
  container.id = "root";
  document.body.appendChild(container);
  const root = lib.createRoot(container);
  lib.flushSync(() => root.render(appElement(lib)));
  unmount = () => lib.flushSync(() => root.unmount());
}

const $ = (selector: string) => document.querySelector(selector)!;
const src = (selector: string) => $(selector).getAttribute("data-inspa-src");
const sources = () => messages.filter((m): m is SourceMessage => m.type === "inspa:source");
const ready = () => messages.find((m) => m.type === "inspa:ready")!;
/** Long enough for the lookup's own turn (a 0 ms timer after the DOM change), also on a loaded machine. */
const turn = () => new Promise((resolve) => setTimeout(resolve, 40));
/** The lookup has said something (it looks again at most every 250 ms while the answer is `none`). */
const said = (count: number) => vi.waitFor(() => expect(sources().length).toBeGreaterThanOrEqual(count), { timeout: 5000, interval: 10 });
const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
const hook = () => (window as unknown as Record<string, unknown>)[HOOK];
const notice = () => [...document.querySelectorAll<HTMLElement>(`[data-inspa-overlay="label"]`)].find((l) => l.style.position === "fixed" && l.style.display === "block");
function mouse(target: Element, type: string) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  unmount?.();
  unmount = undefined;
  overlay?.destroy();
  overlay = undefined;
  const w = window as unknown as Record<string, unknown>;
  delete w[HOOK];
  delete w.__INSPA__;
  delete w.React;
  delete w.ReactDOM;
  document.body.innerHTML = "";
});

describe("a page stamped by the build plugin is left as it is", () => {
  const stamped = `<main data-inspa-src="src/App.tsx:6:12" data-inspa-component="App"><h1 id="title" data-inspa-src="src/App.tsx:7:7" data-inspa-component="App">Invoices</h1></main>`;

  it("stamps there at install: `inspa:ready` says plugin, nothing is installed and nothing else is sent", async () => {
    document.body.innerHTML = stamped;
    const before = document.body.innerHTML;
    install({ version: 1, root: ROOT });
    await turn();
    expect(ready()).toMatchObject({ type: "inspa:ready", source: "plugin" });
    expect(messages.map((m) => m.type)).toEqual(["inspa:ready"]);
    expect(hook()).toBeUndefined();
    expect(document.body.innerHTML).toBe(before);
  });

  it("stamps that arrive with the first render: one `inspa:source` says plugin, and later renders say nothing", async () => {
    install({ version: 1, root: ROOT });
    expect(ready()).not.toHaveProperty("source");
    document.body.innerHTML = stamped;
    await said(1);
    expect(sources()).toEqual([{ type: "inspa:source", version: 1, source: "plugin" }]);
    document.body.insertAdjacentHTML("beforeend", `<p data-inspa-src="src/App.tsx:9:7" data-inspa-component="App">more</p><p>unstamped</p>`);
    await turn();
    expect(sources()).toHaveLength(1);
    expect(hook()).toBeUndefined();
  });

  it("a real React 18 app whose elements carry the plugin's stamps keeps them, with no runtime stamper", async () => {
    install({ version: 1, root: ROOT });
    const lib = loadReact18();
    const container = document.body.appendChild(document.createElement("div"));
    const root = lib.createRoot(container);
    const element = lib.jsxDEV("main", { "data-inspa-src": "src/Plugin.tsx:1:1", "data-inspa-component": "Plugin", children: "hi" }, undefined, false, at("src/Other.tsx", 99, 9), undefined);
    lib.flushSync(() => root.render(element));
    unmount = () => lib.flushSync(() => root.unmount());
    await said(1);
    expect(src("main")).toBe("src/Plugin.tsx:1:1");
    expect(sources()).toEqual([{ type: "inspa:source", version: 1, source: "plugin", react: 18 }]);
    expect(hook()).toBeUndefined();
  });
});

describe("a React 18 page with no build plugin", () => {
  it("runtimeSource: the stamper is in before React loads; hover shows the file and line, a click selects", async () => {
    const o = install({ version: 1, root: ROOT, runtimeSource: true });
    expect(hook()).toBeDefined();
    const lib = loadReact18();
    expect(lib.version).toBe("18.3.1");
    mount(lib);
    // Stamped inside the commit, through the DevTools hook.
    expect(src("#title")).toBe("src/App.tsx:7:7");
    expect(src("#pay")).toBe("src/ui/Pay.tsx:3:10");
    expect($("#pay").getAttribute("data-inspa-usage")).toBe("src/App.tsx:8:7");
    await said(1);
    expect(sources()).toEqual([{ type: "inspa:source", version: 1, source: "runtime", react: 18 }]);

    o.setMode(true);
    mouse($("#title"), "mouseover");
    await frame();
    expect(o.hovered).toBe($("#title"));
    const labels = [...document.querySelectorAll<HTMLElement>(`[data-inspa-overlay="label"]`)].filter((l) => l.style.display === "block");
    expect(labels.map((l) => l.textContent)).toContain("<App> src/App.tsx:7");
    mouse($("#pay"), "click");
    expect(o.selected).toBe($("#pay"));
    const select = messages.find((m) => m.type === "inspa:select");
    expect(select).toMatchObject({ src: "src/ui/Pay.tsx:3:10", component: "Pay", usage: "src/App.tsx:8:7", source: { file: "src/ui/Pay.tsx", line: 3, column: 10 } });
    expect(notice()).toBeUndefined();
  });

  it("#1611: a component outside the project is hovered and selected as its usage; an element nothing places selects nothing, and the page says why", async () => {
    const o = install({ version: 1, root: ROOT, runtimeSource: true });
    const lib = loadReact18();
    const container = document.body.appendChild(document.createElement("div"));
    const root = lib.createRoot(container);
    // <Shared /> is written in src/App.tsx:8; its <button> in a sibling package, outside the project folder.
    function Shared(this: unknown) {
      return lib.jsxDEV("button", { id: "shared", children: "Save" }, undefined, false, { fileName: "/Users/dev/packages/ui/src/Button.tsx", lineNumber: 5, columnNumber: 5 }, this);
    }
    function App(this: unknown) {
      return lib.jsxDEV("main", { id: "main", children: lib.jsxDEV(Shared, {}, undefined, false, at("src/App.tsx", 8, 7), this) }, undefined, false, at("src/App.tsx", 6, 12), this);
    }
    lib.flushSync(() => root.render(lib.jsxDEV(App, {}, undefined, false, at("src/main.tsx", 5, 13), undefined)));
    // A second root that nothing in the project's files renders.
    const loneRoot = lib.createRoot(document.body.appendChild(document.createElement("div")));
    const React = (window as unknown as { React: { createElement(type: string, props: Props, ...children: unknown[]): unknown } }).React;
    lib.flushSync(() => loneRoot.render(React.createElement("aside", { id: "lone" }, "made in code")));
    unmount = () => lib.flushSync(() => (root.unmount(), loneRoot.unmount()));

    o.setMode(true);
    mouse($("#shared"), "mouseover");
    await frame();
    expect(o.hovered).toBe($("#shared"));
    const shown = () => [...document.querySelectorAll<HTMLElement>(`[data-inspa-overlay="label"]`)].filter((l) => l.style.display === "block").map((l) => l.textContent);
    expect(shown()).toContain("Shared, used in src/App.tsx:8");
    mouse($("#shared"), "click");
    expect(o.selected).toBe($("#shared"));
    expect(messages.filter((m) => m.type === "inspa:select").at(-1)).toMatchObject({
      src: "src/App.tsx:8:7",
      component: "Shared",
      label: "Shared, used in src/App.tsx:8",
      usageOf: { component: "Shared", from: "outside", definedIn: "../packages/ui/src/Button.tsx" },
    });
    expect(messages.filter((m) => m.type === "inspa:select").at(-1)).not.toHaveProperty("usage");

    const selects = messages.filter((m) => m.type === "inspa:select").length;
    mouse($("#lone"), "mouseover");
    await frame();
    expect(o.hovered).toBeNull();
    const why = document.querySelector<HTMLElement>(`[data-inspa-overlay="unplaced"]`)!;
    expect(why.style.display).toBe("block");
    expect(why.textContent).toMatch(/^Inspa cannot tell where this element is written.*It cannot be selected\.$/);
    mouse($("#lone"), "click");
    expect(o.selected).toBe($("#shared")); // the click selected nothing: not the element, and nothing around it
    expect(messages.filter((m) => m.type === "inspa:select")).toHaveLength(selects);
    // Pointing at something selectable again takes the sentence away.
    mouse($("#main"), "mouseover");
    await frame();
    expect(why.style.display).toBe("none");
  });

  it("no flag: the page has no stamps after React's first render, so the stamper is installed then", async () => {
    // React loads first (no DevTools hook for it to find), as in an app that only loads the overlay's script.
    const lib = loadReact18();
    install({ version: 1, root: ROOT });
    expect(hook()).toBeUndefined();
    mount(lib);
    expect(src("#title")).toBeNull();
    await said(1);
    expect(src("#title")).toBe("src/App.tsx:7:7");
    expect(src("main")).toBe("src/App.tsx:6:12");
    expect(sources()).toEqual([{ type: "inspa:source", version: 1, source: "runtime", react: 18 }]);
  });

  it("already rendered when the overlay installs: `inspa:ready` itself says runtime", async () => {
    const lib = loadReact18();
    mount(lib);
    install({ version: 1, root: ROOT, runtimeSource: true });
    expect(ready()).toMatchObject({ source: "runtime", react: 18 });
    expect(src("#pay")).toBe("src/ui/Pay.tsx:3:10");
    await turn();
    expect(sources()).toEqual([]);
  });

  it("no project root: none, and the reason says so", async () => {
    const lib = loadReact18();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    install({ version: 1, runtimeSource: true });
    mount(lib);
    await said(1);
    expect(sources()).toEqual([{ type: "inspa:source", version: 1, source: "none", react: 18, detail: whyNoSource(18, undefined) }]);
    expect(warn).toHaveBeenCalledTimes(1);
    // The root arrives later: at the next change of the page, what is there is stamped and the answer changes.
    (window as unknown as { __INSPA__: Record<string, unknown> }).__INSPA__.root = ROOT;
    overlay!.setMode(true);
    await frame();
    expect(notice()?.textContent).toBe(whyNoSource(18, undefined));
    document.body.appendChild(document.createElement("div"));
    await said(2);
    expect(src("#title")).toBe("src/App.tsx:7:7");
    expect(sources().at(-1)).toEqual({ type: "inspa:source", version: 1, source: "runtime", react: 18 });
    await frame();
    expect(notice()).toBeUndefined();
  });
});

describe("a page that cannot be stamped says so once", () => {
  it("React 19: source none with the reason, one console warning, a notice while a select mode is on; nothing throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const lib = await loadReact19();
    expect(Number.parseInt(lib.version, 10)).toBeGreaterThanOrEqual(19);
    const o = install({ version: 1, root: ROOT, runtimeSource: true });
    mount(lib);
    await said(1);
    expect(src("#title")).toBeNull();
    const major = Number.parseInt(lib.version, 10);
    const detail = whyNoSource(major, ROOT);
    expect(detail).toContain(`React ${major}`);
    expect(sources()).toEqual([{ type: "inspa:source", version: 1, source: "none", react: major, detail }]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(`[inspa] ${detail}`);

    // Off: the app is being used, not edited. No notice.
    await frame();
    expect(notice()).toBeUndefined();
    o.setMode(true);
    await frame();
    expect(notice()?.textContent).toBe(detail);
    // Hovering and clicking find nothing, and do not throw.
    mouse($("#title"), "mouseover");
    mouse($("#title"), "click");
    await frame();
    expect(o.hovered).toBeNull();
    expect(o.selected).toBeNull();
    o.setMode(false);
    await frame();
    expect(notice()).toBeUndefined();

    // More renders: still one message and one warning.
    unmount!();
    mount(lib);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(sources()).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("React 19 without the flag: found after the first render, same answer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const lib = await loadReact19();
    install({ version: 1, root: ROOT });
    mount(lib);
    await said(1);
    expect(sources()).toMatchObject([{ source: "none", react: Number.parseInt(lib.version, 10) }]);
  });

  it("runtimeSource and no React at all: none, a while after the page has loaded", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = `<main><h1>Plain HTML</h1></main>`;
    install({ version: 1, root: ROOT, runtimeSource: true });
    expect(ready()).not.toHaveProperty("source");
    await vi.advanceTimersByTimeAsync(NO_REACT_AFTER_MS - 1);
    expect(sources()).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(sources()).toMatchObject([{ type: "inspa:source", source: "none" }]);
    expect(sources()[0]).not.toHaveProperty("react");
    expect(sources()[0]!.detail).toMatch(/no React/i);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("no flag, no React, no stamps: the overlay installs, and says nothing about a source", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `<main><h1>Plain HTML</h1></main>`;
    install();
    document.body.appendChild(document.createElement("p"));
    await vi.advanceTimersByTimeAsync(NO_REACT_AFTER_MS * 4);
    expect(messages.map((m) => m.type)).toEqual(["inspa:ready"]);
    expect(hook()).toBeUndefined();
  });
});

describe("reactMajor", () => {
  it("reads the DevTools hook's renderers, then window.React, then the fiber's shape", () => {
    const win = { [HOOK]: { renderers: new Map([[1, { version: "19.3.1" }]]) }, React: { version: "18.3.1" } } as unknown as Window;
    expect(reactMajor(win, { _debugSource: null })).toBe(19);
    expect(reactMajor({ React: { version: "18.3.1" } } as unknown as Window, { _debugOwner: null })).toBe(18);
    expect(reactMajor({} as Window, { _debugSource: null, _debugOwner: null })).toBe(18);
    expect(reactMajor({} as Window, { _debugOwner: null })).toBe(19);
    // A production fiber has no debug fields.
    expect(reactMajor({} as Window, { tag: 5 })).toBeUndefined();
    expect(reactMajor({} as Window)).toBeUndefined();
  });
});
