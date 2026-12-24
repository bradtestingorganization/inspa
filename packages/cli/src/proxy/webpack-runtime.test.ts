/**
 * #1614: the statements the proxy adds to a webpack runtime, on the runtimes the compat fixtures' dev servers
 * really serve (test/fixtures/webpack-runtime/: their module tables emptied, their startup reduced to the
 * entry, captured 2026-11-16 from webpack 5.112.2):
 *   - cra5.runtime.js.txt: Create React App 5 (`cheap-module-source-map`, `const`/`let` output, a lazy chunk);
 *   - webpack5-eval.runtime.js.txt: webpack-babel-react18 (`eval-source-map`, with its banner).
 * The changed runtime is then RUN, with the real capture of the early script, its own HMR and React Refresh
 * interceptors, and fake app modules, in a page of its own (a `vm` context whose global is the page's window):
 * what each module version made is known, with the script it came in.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { carriedMap, needsServedText } from "@inspa/overlay/runtime-source/bundled";
import { installCapture, type Capture } from "@inspa/overlay/runtime-source/react19/capture";
import { startProxy, type ProxyHandle } from "./index.js";
import { CAPTURE_MODULE } from "./react19/early.js";
import { createWebpackRuntimeTransform, transformWebpackRuntime } from "./webpack-runtime.js";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "fixtures", "webpack-runtime");
const CRA = readFileSync(path.join(FIXTURES, "cra5.runtime.js.txt"), "utf8");
const EVAL = readFileSync(path.join(FIXTURES, "webpack5-eval.runtime.js.txt"), "utf8");
const RUNTIME_ID = "./node_modules/react/jsx-dev-runtime.js";

type Win = Record<string | symbol, unknown>;
/** The page: a context of its own, whose global object is this one. */
let win: Win;
let current: { src: string; tagName?: string } | null = null;

beforeEach(() => {
  current = null;
  win = { document: {} };
  Object.defineProperty(win.document, "currentScript", { configurable: true, get: () => current });
  win.self = win;
  vm.createContext(win);
});

describe("transformWebpackRuntime", () => {
  for (const [name, text, chunkLine] of [
    ["CRA 5", CRA, "let [chunkIds, moreModules, runtime] = data;"],
    ["webpack 5 with eval source maps", EVAL, "let [chunkIds, moreModules, runtime] = data;"],
  ] as const) {
    it(`${name}: hands over __webpack_require__ after \`.i = []\`, notes chunk and hot-update modules, moves no line`, () => {
      const out = transformWebpackRuntime(text)!;
      expect(out).not.toBeNull();
      expect(out.split("\n")).toHaveLength(text.split("\n").length);
      const lines = out.split("\n");
      expect(lines.find((l) => l.includes("__webpack_require__.i = [];"))).toContain("var __inspaWebpack__ = (function () {");
      expect(lines.find((l) => l.includes(chunkLine))).toContain("__inspaWebpack__.scripts(moreModules)");
      expect(lines.find((l) => /\["webpackHotUpdate[^"]*"\] = \(chunkId, moreModules, runtime\) => \{/.test(l))).toContain(
        "__inspaWebpack__.scripts(moreModules)",
      );
      // Every other line is as webpack wrote it.
      expect(lines.filter((l, i) => l !== text.split("\n")[i])).toHaveLength(3);
      // Served twice (a proxy behind a proxy): changed once.
      expect(transformWebpackRuntime(out)).toBeNull();
    });
  }

  it("changes nothing it does not recognise: a production runtime, a chunk, the block out of order; and only once", () => {
    expect(transformWebpackRuntime(CRA.replace("__webpack_require__.i = [];", ""))).toBeNull(); // no hot updates
    expect(transformWebpackRuntime('(self["webpackChunkapp"] = self["webpackChunkapp"] || []).push([["x"], {}]);')).toBeNull();
    const swapped = CRA.replace("__webpack_require__.m = __webpack_modules__;", "__TMP__")
      .replace("__webpack_require__.c = __webpack_module_cache__;", "__webpack_require__.m = __webpack_modules__;")
      .replace("__TMP__", "__webpack_require__.c = __webpack_module_cache__;");
    expect(transformWebpackRuntime(swapped)).toBeNull();
    // Something between the three statements other than blank lines and comments: not webpack's block.
    expect(
      transformWebpackRuntime(CRA.replace("__webpack_require__.c = __webpack_module_cache__;", "__webpack_require__.c = __webpack_module_cache__; x();")),
    ).toBeNull();
    // Without the optional callbacks it still hands the runtime over.
    const bare = transformWebpackRuntime(CRA.replace("let [chunkIds, moreModules, runtime] = data;", "let chunkIds = data[0];"))!;
    expect(bare.split("__inspaWebpack__.scripts").length - 1).toBe(1);
  });

  // QA on PR #1653: webpack's runtime text in the app's own code. The module table comes before the runtime.
  const DECOY_MODULE = [
    '"./src/index.tsx": ((module) => {',
    '  const inString = "__webpack_require__.m = __webpack_modules__; __webpack_require__.c = __webpack_module_cache__; __webpack_require__.i = [];";',
    "  const inTemplate = `",
    "/******/ \t__webpack_require__.m = __webpack_modules__;",
    "/******/ \t",
    "/******/ \t__webpack_require__.c = __webpack_module_cache__;",
    "/******/ \t__webpack_require__.i = [];",
    '/******/ \t\tself["webpackHotUpdateapp"] = (chunkId, moreModules, runtime) => {',
    "/******/ \t\t\tlet [chunkIds, moreModules, runtime] = data;",
    "`;",
    "  // __webpack_require__.m = __webpack_modules__; __webpack_require__.c = __webpack_module_cache__; __webpack_require__.i = [];",
    "  /* __webpack_require__.m = __webpack_modules__;\n__webpack_require__.c = __webpack_module_cache__;\n__webpack_require__.i = []; */",
    "  const inRegex = /__webpack_require__.m = __webpack_modules__; __webpack_require__.c = __webpack_module_cache__; __webpack_require__.i = \\[\\];/;",
    "  globalThis.__decoy = { inString, inTemplate, inRegex: String(inRegex) };",
    "})",
  ].join("\n");
  const withDecoy = (runtime: string) => runtime.replace("var __webpack_modules__ = ({});", `var __webpack_modules__ = ({\n${DECOY_MODULE}\n});`);

  for (const [name, text] of [
    ["CRA 5", CRA],
    ["webpack 5 with eval source maps", EVAL.replace('"./src/main.tsx"', '"./src/index.tsx"')],
  ] as const) {
    it(`${name}: the runtime's text in a module's string, template literal, comment or regex is left alone; the real runtime is still found`, () => {
      const decoyed = withDecoy(text);
      const out = transformWebpackRuntime(decoyed)!;
      expect(out).not.toBeNull();
      expect(out).toContain(DECOY_MODULE); // the app's code exactly as it was
      expect(out.split("var __inspaWebpack__ =").length - 1).toBe(1);
      const hooked = out.split("\n").findIndex((l) => l.includes("var __inspaWebpack__ ="));
      expect(out.split("\n")[hooked]).toMatch(/^\/\*{6}\/ \t__webpack_require__\.i = \[\]; var __inspaWebpack__/);
      expect(hooked).toBeGreaterThan(decoyed.split("\n").findIndex((l) => l.startsWith("/***/ ") || l.includes("__webpack_module_cache__ = {}")));
      // It runs, and the app's values are what it wrote.
      current = { src: "http://127.0.0.1:3000/main.js", tagName: "SCRIPT" };
      vm.runInContext(out, win);
      current = null;
      const decoy = win.__decoy as { inString: string; inTemplate: string; inRegex: string };
      expect(decoy.inString).toBe("__webpack_require__.m = __webpack_modules__; __webpack_require__.c = __webpack_module_cache__; __webpack_require__.i = [];");
      expect(decoy.inTemplate).toContain("/******/ \t__webpack_require__.i = [];\n/******/ \t\tself[");
      expect(decoy.inTemplate).not.toContain("__inspaWebpack__");
    });
  }

  it("two runtimes in one script (two bundles one after the other): each is handed over", () => {
    const two = transformWebpackRuntime(`${CRA}\n${CRA}`)!;
    expect(two.split("var __inspaWebpack__ =").length - 1).toBe(2);
  });

  it("a script that does not parse, or a bootstrap without its module table: unchanged", () => {
    expect(transformWebpackRuntime(CRA.replace("/******/ \t// The module cache", "/******/ \t// The module cache\n/******/ \tconst = ;"))).toBeNull();
    expect(transformWebpackRuntime(CRA.replace("var __webpack_modules__ = ({});", "var modules = ({});"))).toBeNull();
  });

  it("as a stream: a runtime is changed whatever its chunking, anything else passes through as it came", async () => {
    const run = async (text: string, size: number) => {
      const stream = createWebpackRuntimeTransform();
      const out: Buffer[] = [];
      stream.on("data", (c: Buffer) => out.push(c));
      const done = new Promise((resolve) => stream.on("end", resolve));
      const bytes = Buffer.from(text);
      for (let i = 0; i < bytes.length; i += size) stream.write(bytes.subarray(i, i + size));
      stream.end();
      await done;
      return Buffer.concat(out).toString();
    };
    expect(await run(CRA, 1000)).toBe(transformWebpackRuntime(CRA));
    expect(await run(EVAL, 7)).toBe(transformWebpackRuntime(EVAL));
    expect(await run(CRA, 65536)).toBe(transformWebpackRuntime(CRA));
    // Multi-byte text cut anywhere comes out whole.
    const accents = CRA.replace("// The module cache", "// The module cache: é, ü, 😀");
    expect(await run(accents, 3)).toBe(transformWebpackRuntime(accents));
    const vite = `import { jsxDEV } from "/node_modules/.vite/deps/react_jsx-dev-runtime.js";\n${"x".repeat(10_000)}`;
    expect(await run(vite, 300)).toBe(vite);
    expect(await run("short", 2)).toBe("short");
  });
});

// ── the changed runtime, run ──

const fakeJsx = () => ({ jsxDEV: (type: unknown, props: object, _k?: unknown, _s?: unknown, source?: unknown) => ({ type, props, _source: source }) });
const appFactory = (file: string, line: number) =>
  function (module: { exports: Record<string, unknown> }, _e: unknown, require: ((id: string) => Record<string, unknown>) & Record<string, unknown>) {
    const rt = require(RUNTIME_ID);
    module.exports.helpers = ["d", "r", "o", "$Refresh$"].filter((k) => k in require);
    module.exports.render = () =>
      (rt.jsxDEV as (...a: unknown[]) => { _source: unknown })("h1", {}, undefined, false, { fileName: `/app/${file}`, lineNumber: line, columnNumber: 3 });
  };

type Require = ((id: string) => Record<string, unknown>) & Record<string, unknown>;

/**
 * Run the changed `runtime` as the script at `src`, with `modules` as its module table and `./src/index.tsx` as
 * its entry. Returns the `require` the entry was given (webpack's helpers, `.m`, `.c`, `.i`, read through it).
 */
function runRuntime(runtime: string, src: string, modules: Record<string, unknown>): Require {
  const changed = transformWebpackRuntime(runtime)!.replace("var __webpack_modules__ = ({});", "var __webpack_modules__ = (globalThis.__testModules);");
  const entry = modules["./src/index.tsx"] as (m: unknown, e: unknown, r: Require) => void;
  let given: Require | null = null;
  win.__testModules = {
    ...modules,
    "./src/index.tsx": function (this: unknown, m: unknown, e: unknown, r: Require) {
      given = r;
      return entry.call(this, m, e, r);
    },
  };
  current = { src, tagName: "SCRIPT" };
  try {
    vm.runInContext(changed, win);
  } finally {
    current = null;
    delete win.__testModules;
  }
  return given!;
}

describe("the changed CRA runtime, run with the early script's capture", () => {
  const BUNDLE = "http://127.0.0.1:3000/static/js/bundle.js";
  const HOT = "http://127.0.0.1:3000/main.1381e618e016504c313e.hot-update.js";
  const CHUNK = "http://127.0.0.1:3000/static/js/src_shapes_LazyPanel_tsx.chunk.js";

  it("each module version is known with the script it came in: the bundle, a lazy chunk, a hot update", () => {
    const capture = installCapture(win as unknown as Window) as Capture;
    const req = runRuntime(CRA, BUNDLE, {
      [RUNTIME_ID]: (m: { exports: unknown }) => void (m.exports = fakeJsx()),
      "./src/index.tsx": appFactory("src/index.tsx", 4),
    });
    expect(typeof req).toBe("function");
    const exports = (req.c as Record<string, { exports: Record<string, unknown> }>)["./src/index.tsx"]!.exports;
    // HMR's and React Refresh's interceptors (after ours) still hand the module webpack's helpers.
    expect(exports.helpers).toEqual(["d", "r", "o", "$Refresh$"]);
    const made = (exports.render as () => { _source: unknown })();
    expect(capture.via).toBe("webpack");
    const table = req.m as Record<string, unknown>;
    const first = table["./src/index.tsx"];
    expect(capture.moduleOfSource(made._source)).toMatchObject({ url: "./src/index.tsx", factory: first, chunk: BUNDLE });
    // No map in its code: its text is asked of the proxy (./source-text.ts).
    expect(carriedMap(capture.moduleOfSource(made._source)!)).toBeNull();
    expect(needsServedText(capture.moduleOfSource(made._source))).toBe(true);

    // A lazy chunk: its script pushes its modules onto the chunk array the runtime listens to.
    const lazy = appFactory("src/shapes/LazyPanel.tsx", 2);
    current = { src: CHUNK };
    (win.webpackChunkcompat_cra5_react18 as { push(e: unknown): void }).push([["src_shapes_LazyPanel_tsx"], { "./src/shapes/LazyPanel.tsx": lazy }]);
    current = null;
    const panel = (req("./src/shapes/LazyPanel.tsx").render as () => { _source: unknown })();
    expect(capture.moduleOfSource(panel._source)).toMatchObject({ factory: lazy, chunk: CHUNK });

    // A hot update: its script calls the runtime's global with the new factory; HMR then runs it again.
    const next = appFactory("src/index.tsx", 5);
    current = { src: HOT };
    try {
      (win.webpackHotUpdatecompat_cra5_react18 as (id: string, m: object) => void)("main", { "./src/index.tsx": next });
    } catch {
      // webpack's own part of the callback needs an update in progress (its `hmrC.jsonp`); the note comes first
    }
    current = null;
    (req.m as Record<string, unknown>)["./src/index.tsx"] = next;
    delete (req.c as Record<string, unknown>)["./src/index.tsx"];
    const again = (req("./src/index.tsx").render as () => { _source: unknown })();
    expect(capture.moduleOfSource(again._source)).toMatchObject({ factory: next, chunk: HOT });
    expect(capture.moduleOfSource(made._source)).toMatchObject({ factory: first, chunk: BUNDLE });
  });

  it("nothing the app's code can see is changed: no global, no prototype, the app's own interceptor list keeps its length", () => {
    installCapture(win as unknown as Window);
    const before = new Set(Object.getOwnPropertyNames(win));
    const req = runRuntime(CRA, BUNDLE, { "./src/index.tsx": () => {} });
    const added = Object.getOwnPropertyNames(win).filter((name) => !before.has(name));
    // Only webpack's own globals (its chunk array and hot-update callback).
    expect(added.every((name) => /^webpack(Chunk|HotUpdate)/.test(name))).toBe(true);
    expect(vm.runInContext('Object.getOwnPropertyDescriptor(Function.prototype, "i") === undefined && !("i" in function () {})', win)).toBe(true);
    // webpack's own list: HMR's, React Refresh's and the capture's interceptors.
    expect((req.i as unknown[]).length).toBe(3);
  });

  it("two webpack runtimes on one page: each one's modules are known with its own script", () => {
    const capture = installCapture(win as unknown as Window) as Capture;
    const one = appFactory("src/index.tsx", 4);
    const two = appFactory("src/index.tsx", 4);
    const a = runRuntime(CRA, BUNDLE, { [RUNTIME_ID]: (m: { exports: unknown }) => void (m.exports = fakeJsx()), "./src/index.tsx": one });
    const b = runRuntime(EVAL.replace('"./src/main.tsx"', '"./src/index.tsx"'), "http://127.0.0.1:3000/second.js", {
      [RUNTIME_ID]: (m: { exports: unknown }) => void (m.exports = fakeJsx()),
      "./src/index.tsx": two,
    });
    expect(a).not.toBe(b);
    const fromA = (a.c as Record<string, { exports: Record<string, () => { _source: unknown }> }>)["./src/index.tsx"]!.exports.render!();
    const fromB = (b.c as Record<string, { exports: Record<string, () => { _source: unknown }> }>)["./src/index.tsx"]!.exports.render!();
    expect(capture.moduleOfSource(fromA._source)).toMatchObject({ factory: (a.m as Record<string, unknown>)["./src/index.tsx"], chunk: BUNDLE });
    expect(capture.moduleOfSource(fromB._source)).toMatchObject({
      factory: (b.m as Record<string, unknown>)["./src/index.tsx"],
      chunk: "http://127.0.0.1:3000/second.js",
    });
    expect((a.m as Record<string, unknown>)["./src/index.tsx"]).not.toBe((b.m as Record<string, unknown>)["./src/index.tsx"]);
  });

  it("with no early script on the page the changed runtime runs exactly as before", () => {
    const req = runRuntime(CRA, BUNDLE, {
      [RUNTIME_ID]: (m: { exports: unknown }) => void (m.exports = fakeJsx()),
      "./src/index.tsx": appFactory("src/index.tsx", 4),
    });
    expect(win.__INSPA_R19__).toBeUndefined();
    // The entry ran, with webpack's helpers, and only HMR's and React Refresh's interceptors are in the list.
    expect((req.c as Record<string, { exports: Record<string, unknown> }>)["./src/index.tsx"]!.exports.helpers).toEqual(["d", "r", "o", "$Refresh$"]);
    expect((req.i as unknown[]).length).toBe(2);
  });
});

// ── through the proxy: Subresource Integrity ──

describe("the proxy and pages with Subresource Integrity", () => {
  const RUNTIME = CRA;
  const VITE_DEP = "export default 1;\n";
  let upstream: http.Server;
  let overlayDir: string;
  let proxy: ProxyHandle;
  const off: string[] = [];
  const page = (integrity: boolean) =>
    `<!doctype html><html><head><title>app</title></head><body><div id="root"></div>${"<!-- filler -->".repeat(400)}<script defer src="/static/js/bundle.js"${integrity ? ' integrity="sha384-' + "A".repeat(64) + '" crossorigin="anonymous"' : ""}></script></body></html>`;
  beforeAll(async () => {
    overlayDir = mkdtempSync(path.join(tmpdir(), "inspa-proxy-sri-"));
    writeFileSync(path.join(overlayDir, "client.js"), "export function installOverlay() {}\n");
    mkdirSync(path.dirname(path.join(overlayDir, CAPTURE_MODULE)), { recursive: true });
    writeFileSync(path.join(overlayDir, CAPTURE_MODULE), "export function installCapture(win) { return {}; }\n");
    upstream = http.createServer((req, res) => {
      if (req.url === "/plain") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(page(false));
      } else if (req.url === "/sri") {
        res.writeHead(200, { "content-type": "text/html" });
        // The tag comes in a second piece, as a streamed page may send it.
        const html = page(true);
        const cut = html.indexOf("integrity") - 3;
        res.write(html.slice(0, cut));
        setTimeout(() => res.end(html.slice(cut)), 20);
      } else if (req.url === "/static/js/bundle.js") {
        res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
        res.end(RUNTIME);
      } else if (req.url === "/node_modules/.vite/deps/react.js?v=1") {
        res.writeHead(200, { "content-type": "text/javascript", "content-length": VITE_DEP.length });
        res.end(VITE_DEP);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    proxy = await startProxy({
      target: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      root: "/app",
      overlayDir,
      onRuntimeEditsOff: (why) => off.push(why),
    });
  });
  afterAll(async () => {
    await proxy.close();
    await new Promise<void>((r) => upstream.close(() => r()));
    rmSync(overlayDir, { recursive: true, force: true });
  });

  const get = async (url: string, dest: string) => (await fetch(`${proxy.url}${url}`, { headers: { "sec-fetch-dest": dest } })).text();

  it("keeps the length of Vite's bundled packages: without it Chrome drops a large one that several pages load at once", async () => {
    await get("/plain", "document");
    const dep = await fetch(`${proxy.url}/node_modules/.vite/deps/react.js?v=1`, { headers: { "sec-fetch-dest": "script" } });
    expect(await dep.text()).toBe(VITE_DEP);
    expect(dep.headers.get("content-length")).toBe(String(VITE_DEP.length));
  });

  it("edits the runtime while no page uses integrity, and serves it exactly as sent from the first page that does on", async () => {
    await get("/plain", "document");
    expect(await get("/static/js/bundle.js", "script")).toBe(transformWebpackRuntime(RUNTIME));
    expect(off).toEqual([]);
    const html = await get("/sri", "document");
    expect(html).toContain('integrity="sha384-'); // the page is not changed there
    expect(off).toHaveLength(1);
    expect(await get("/static/js/bundle.js", "script")).toBe(RUNTIME);
    await get("/sri", "document");
    expect(off).toHaveLength(1); // said once
  });
});
