// @vitest-environment jsdom
/**
 * A React 19 page through the proxy's early script reports `runtime` (#1422): the whole overlay
 * (src/features/runtime-source.ts, the stamper, the React 19 reader with its own map
 * loader) on the repo's real React 19 development build.
 *
 * The page is put together the way the proxy does it: the capture is installed first, React loads
 * after it, and `jsxDEV` is wrapped before the app's code runs. The app's code is evaluated under an
 * `http://` file name, so the stacks React records name a module URL, and `fetch` serves that
 * module with an inline source map (line N of the module is line N + 100 of `src/App.tsx`).
 */
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/client.js";
import { whyNoSource } from "../src/features/runtime-source.js";
import type { OverlayToUiMessage, SourceMessage } from "../src/protocol.js";
import { installCapture } from "../src/runtime-source/index.js";
import { loadReact19 } from "../src/runtime-source/test/react19.mjs";
import { clearBundlerGlobals } from "../src/runtime-source/test/page-globals.js";

const ROOT = "/Users/dev/app";
const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const SHIFT = 100;
const w = window as unknown as Record<string, unknown>;

const APP = [
  `(function (jsxDEV) {`,
  `  function Pay() {`,
  `    return jsxDEV("button", { id: "pay", children: "Pay" });`,
  `  }`,
  `  function App() {`,
  `    return jsxDEV("main", {`,
  `      id: "main",`,
  `      children: [`,
  `        jsxDEV("h1", { id: "title", children: "Invoices" }, "title"),`,
  `        jsxDEV(Pay, {}, "pay"),`,
  `      ],`,
  `    });`,
  `  }`,
  `  return jsxDEV(App, {});`,
  `})`,
].join("\n");
/** The 1-based line of the module on which `text` is written. */
const lineOf = (text: string) => APP.split("\n").findIndex((line) => line.includes(text)) + 1;
/** `src/App.tsx:<line>:1`: where the map sends the JSX call written as `text`. */
const mapped = (text: string) => `src/App.tsx:${lineOf(text) + SHIFT}:1`;
/** One segment per generated line: column 0 → the same line plus SHIFT, column 0, of sources[0]. */
const MAP = JSON.stringify({
  version: 3,
  sources: ["App.tsx"],
  mappings: [
    "AAoGA",
    ...APP.split("\n")
      .slice(1)
      .map(() => "AACA"),
  ].join(";"),
});
const moduleText = (withMap: boolean) => (withMap ? `${APP}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(MAP).toString("base64")}` : APP);

let overlay: OverlayHandle | undefined;
let messages: OverlayToUiMessage[] = [];
let unmount: (() => void) | undefined;
let asked: string[] = [];
let page = 0;

/** Build the page; `url` is the module the app's JSX is "in". Each test has its own (the reader keeps maps by URL). */
function open(options: { capture: boolean; map: boolean }) {
  const url = `http://localhost:5173/src/App.tsx?page=${++page}`;
  asked = [];
  vi.stubGlobal("fetch", async (input: string) => (asked.push(String(input)), { ok: String(input) === url, text: async () => moduleText(options.map) }));
  const capture = options.capture ? installCapture(window) : null;
  w.__INSPA__ = { version: 1, root: ROOT, runtimeSource: true };
  messages = [];
  overlay = installOverlay({ post: (m) => messages.push(m), storage: null });
  const lib = loadReact19(w[HOOK]);
  capture?.wrap(lib.runtime, "vite");
  const app = (vm.runInThisContext(APP, { filename: url }) as (jsxDEV: unknown) => unknown)(lib.runtime.jsxDEV);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = lib.client.createRoot(container);
  lib.ReactDOM.flushSync(() => root.render(app));
  unmount = () => lib.ReactDOM.flushSync(() => root.unmount());
  return { url, version: lib.React.version as string };
}

const attr = (selector: string, name: string) => document.querySelector(selector)!.getAttribute(`data-inspa-${name}`);
const sources = () => messages.filter((m): m is SourceMessage => m.type === "inspa:source");
const said = (count: number) => vi.waitFor(() => expect(sources().length).toBeGreaterThanOrEqual(count), { timeout: 5000, interval: 10 });

// A capture of another file's test must not be replayed here, nor this one's there (`isolate: false`).
// The first test starts from what the file before it left in the shared window, so it gets the same clean page as
// the others (#322: only the first test of this file failed in CI, with no message at all): an overlay still
// installed would be returned by installOverlay and post to that file's listener, a DevTools hook would be the
// one React registers with, and that file's elements would be in the page the lookup reads.
beforeEach(() => {
  clearBundlerGlobals();
  (w.__INSPA_OVERLAY__ as OverlayHandle | undefined)?.destroy();
  delete w.__INSPA_OVERLAY__;
  delete w[HOOK];
  delete w.__INSPA__;
  document.body.innerHTML = "";
});

afterEach(() => {
  clearBundlerGlobals();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  unmount?.();
  unmount = undefined;
  overlay?.destroy();
  overlay = undefined;
  delete w[HOOK];
  delete w.__INSPA__;
  delete w.__INSPA_R19__;
  document.body.innerHTML = "";
});

describe("a React 19 page with the early script, and no build plugin", () => {
  it("reports runtime, with the stamps the build plugin would write, after one request for the module", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { url, version } = open({ capture: true, map: true });
    expect(Number.parseInt(version, 10)).toBe(19);
    await said(1);
    // One answer, and it is not `none` first: the lookup waits while the module's map is loading.
    expect(sources()).toEqual([{ type: "inspa:source", version: 1, source: "runtime", react: 19 }]);
    expect(warn).not.toHaveBeenCalled();
    expect(asked).toEqual([url]);

    expect(attr("#title", "src")).toBe(mapped(`jsxDEV("h1"`));
    expect(attr("#title", "component")).toBe("App");
    expect(attr("#title", "usage")).toBeNull();
    expect(attr("#main", "src")).toBe(mapped(`jsxDEV("main"`));
    expect(attr("#pay", "src")).toBe(mapped(`jsxDEV("button"`));
    expect(attr("#pay", "component")).toBe("Pay");
    expect(attr("#pay", "usage")).toBe(mapped(`jsxDEV(Pay`));

    // Selecting works as on any stamped page.
    overlay!.setMode(true);
    document.querySelector("#title")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(messages.filter((m) => m.type === "inspa:select").at(-1)).toMatchObject({ src: mapped(`jsxDEV("h1"`) });
  });

  it("a dev server that sends no source map: none, and the sentence says so", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    open({ capture: true, map: false });
    await said(1);
    const counts = { pending: 0, "no-capture": 0, "no-stack": 0, placeholder: 0, server: 0, "no-map": 3, stale: 0 };
    const detail = whyNoSource(19, ROOT, counts);
    expect(detail).toMatch(/no source maps/);
    expect(sources()).toEqual([{ type: "inspa:source", version: 1, source: "none", react: 19, detail }]);
    expect(attr("#title", "src")).toBeNull();
  });

  it("without the early script: none, nothing is fetched, and the sentence names the build plugin", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    open({ capture: false, map: true });
    await said(1);
    const detail = whyNoSource(19, ROOT);
    expect(detail).toMatch(/was not in the page before React started/);
    expect(detail).toMatch(/\(inspa init\)/);
    expect(sources()).toEqual([{ type: "inspa:source", version: 1, source: "none", react: 19, detail }]);
    expect(asked).toEqual([]);
  });
});

describe("whyNoSource on React 19", () => {
  const counts = (over: Record<string, number>) => ({ pending: 0, "no-capture": 0, "no-stack": 0, placeholder: 0, server: 0, "no-map": 0, stale: 0, ...over });

  it("is one sentence per reason, picked by what most elements have", () => {
    expect(whyNoSource(19, ROOT, counts({ "no-stack": 40, "no-capture": 2 }))).toMatch(/React 19\.1 and later do/);
    expect(whyNoSource(19, ROOT, counts({ server: 12, "no-capture": 3 }))).toMatch(/Server Components/);
    expect(whyNoSource(19, ROOT, counts({ placeholder: 9 }))).toMatch(/stopped recording/);
    expect(whyNoSource(19, ROOT, counts({ "no-map": 1 }))).toMatch(/no source maps/);
    expect(whyNoSource(19, ROOT, counts({}))).toBe(whyNoSource(19, ROOT));
    for (const reason of ["no-capture", "no-stack", "placeholder", "server", "no-map"]) {
      const sentence = whyNoSource(19, ROOT, counts({ [reason]: 1 }));
      expect(sentence).toContain("React 19");
      expect(sentence).toMatch(/build plugin/);
    }
  });

  it("still says first when the project folder is unknown, and leaves React 18 as it was", () => {
    expect(whyNoSource(19, undefined)).toMatch(/project folder/);
    expect(whyNoSource(18, ROOT, counts({ "no-map": 5 }))).toBe(whyNoSource(18, ROOT));
  });
});
