// @vitest-environment jsdom
/**
 * The capture on webpack apps that are not Next (#1614): a hand-written webpack 5 + babel-loader
 * config, and Create React App 5. Their runtime has no `webpackChunk_N_E` (one bundle has no chunk
 * array at all), so the local proxy adds a statement to the runtime it serves that hands
 * `__webpack_require__` to the capture's hook (packages/cli/src/proxy/webpack-runtime.ts, where the
 * real runtimes are run; here a small one stands in for them). The names and
 * numbers below are the ones the compat fixtures' dev servers really serve
 * (scripts/compat/test/fixtures/webpack-babel-react18 and cra5-react18, captured 2026-11-16):
 *   - webpack-babel-react18 (`devtool: "eval-cheap-module-source-map"`): each factory `eval`s its code,
 *     which ends with its own map, `sources: ["webpack://compat-webpack-babel-react18/./src/App.tsx?1c6d"]`;
 *   - cra5-react18 (`cheap-module-source-map`): factories are plain functions in
 *     `/static/js/bundle.js`, which ends with `//# sourceMappingURL=bundle.js.map`; that map names
 *     every module by its absolute path (`devtoolModuleFilenameTemplate`), and a hot update comes in
 *     `/main.<hash>.hot-update.js` with a map of its own;
 *   - both: Babel's development JSX transform passes `{ fileName: <absolute path>, lineNumber,
 *     columnNumber }` with a 1-based column (`lineNumber: 16, columnNumber: 9` for `<h1>` in App.tsx).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetNotedOutside, recordedOutside } from "../build-root.js";
import { carriedMap, createServedTextLoader, needsServedText, versionText } from "../bundled.js";
import { hashSource, sourceMark } from "../hash.js";
import { createReact18Reader } from "../react18.js";
import { clearBundlerGlobals } from "../test/page-globals.js";
import { setSourceVersions, type SourceVersions } from "../versions.js";
import { installCapture } from "./capture.js";
import { createMapLoader, MAP_TIMEOUT_MS, MAX_MAP_BYTES } from "./maps.js";
import { createReact19Reader } from "./reader.js";

const ROOT = "/Users/dev/app";
type Win = Record<string, unknown>;
type Props = Record<string, unknown>;
const win = window as unknown as Win;
const ORIGIN = "http://127.0.0.1:3000";
const BUNDLE = `${ORIGIN}/static/js/bundle.js`;
const HOT = `${ORIGIN}/main.1381e618e016504c313e.hot-update.js`;
const RUNTIME_ID = "./node_modules/react/jsx-dev-runtime.js";
const APP_ID = "./src/App.tsx";

const APP = ["export function App() {", "  return (", "    <main>", '      <h1 className="title">Studio projects</h1>', "    </main>", "  );", "}", ""].join(
  "\n",
);
const APP_MOVED = APP.replace("    <main>\n", "    <main>\n      {/* a line above */}\n");
/** The source argument Babel's development transform gives the `<h1>`: absolute path, 1-based line and column. */
const h1Arg = (text: string) => {
  const lines = text.split("\n");
  const line = lines.findIndex((l) => l.includes("<h1")) + 1;
  return { fileName: `${ROOT}/src/App.tsx`, lineNumber: line, columnNumber: lines[line - 1]!.indexOf("<h1") + 1 };
};

let page: { currentScript: { src: string } | null };
beforeEach(() => {
  clearBundlerGlobals();
  page = { currentScript: null };
  Object.defineProperty(document, "currentScript", { configurable: true, get: () => page.currentScript });
});
afterEach(() => {
  clearBundlerGlobals();
  // installCapture puts its own DevTools hook on the window when there is none. Under `isolate: false` the next
  // jsdom file shares this window, so a hook left here is one that file never installed (#63: PR #191's check
  // failed on overlay-runtime-source.test.ts 'nothing is installed', and the React 19 overlay test's capture wrapped
  // this file's stale hook).
  delete win.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  delete (document as unknown as Win).currentScript;
  for (const name of Object.keys(win)) if (/^webpack(HotUpdate|Chunk)/.test(name)) delete win[name];
  setSourceVersions(window, null);
  document.body.innerHTML = "";
});

const fakeJsxRuntime = (react18: boolean) => ({
  jsxDEV: (type: unknown, props: Props, _key?: unknown, _isStatic?: unknown, source?: unknown) => ({ type, props, ...(react18 ? { _source: source } : {}) }),
});

/** CRA's factory: a plain function (its text has no map), importing the runtime as webpack compiles it. */
const plainFactory = (text: string, props: Props) =>
  function (module: { exports: Record<string, unknown> }, _exports: unknown, require: ((id: string) => Record<string, unknown>) & { d?: unknown }) {
    const rt = require(RUNTIME_ID);
    module.exports.d = typeof require.d;
    module.exports.render = () => (rt.jsxDEV as (...a: unknown[]) => unknown)("h1", props, undefined, false, h1Arg(text));
  };

/** The hand-written config's factory: `eval` of the code, which ends with its own map. */
function evalFactory(text: string, props: Props) {
  const map = JSON.stringify({ version: 3, sources: ["webpack://compat-webpack-babel-react18/./src/App.tsx?1c6d"], sourcesContent: [text], mappings: "AAAA" });
  const code = [
    `var rt = __webpack_require__(${JSON.stringify(RUNTIME_ID)});`,
    `module.exports.render = function () { return (0, rt.jsxDEV)("h1", props, undefined, false, ${JSON.stringify(h1Arg(text))}); };`,
    `//# sourceURL=webpack-internal:///${APP_ID}`,
    `//# sourceMappingURL=data:application/json;charset=utf-8;base64,${Buffer.from(map).toString("base64")}`,
  ].join("\n");
  return new Function("props", `return function (module, exports, __webpack_require__) { eval(${JSON.stringify(code)}); };`)(props) as (
    ...args: unknown[]
  ) => void;
}

/**
 * webpack 5's development runtime with hot updates, as the bundle starts it: the module table, the
 * cache, then `.i = []` and, right after it, the proxy's statement that hands `__webpack_require__` to
 * the capture's hook; HMR's interceptor (its `createRequire` copies the require's OWN properties) and
 * the hot-update global come after, and the proxy's note is the first thing the global does. No chunk array.
 */
function startWebpack(runtime: object, app: (...a: never[]) => void) {
  page.currentScript = { src: BUNDLE };
  const modules: Record<string, unknown> = { [RUNTIME_ID]: (module: { exports: unknown }) => void (module.exports = runtime), [APP_ID]: app };
  const cache: Record<string, { exports: Record<string, unknown> }> = {};
  const req = function (id: string): Record<string, unknown> {
    if (cache[id]) return cache[id]!.exports;
    const module = (cache[id] = { exports: {} });
    const options = { id, module, factory: modules[id] as (...a: unknown[]) => void, require: req };
    for (const handler of req.i) handler(options);
    options.factory.call(module.exports, module, module.exports, options.require);
    return module.exports;
  } as ((id: string) => Record<string, unknown>) & { m: object; c: object; i: ((o: { require: unknown }) => void)[]; d: () => void; r: () => void };
  req.m = modules;
  req.c = cache;
  req.i = [];
  const hook = (win.__INSPA_R19__ as Record<symbol, (r: unknown, s: string) => { scripts(m: unknown): void } | null>)[Symbol.for("inspa.webpack")]!;
  const slot = hook(req, BUNDLE);
  req.d = () => {};
  req.r = () => {};
  req.i.push((options) => {
    const inner = options.require as Record<string, unknown> & ((id: string) => unknown);
    const fn = ((id: string) => inner(id)) as unknown as Record<string, unknown>;
    for (const name in inner)
      if (Object.prototype.hasOwnProperty.call(inner, name) && name !== "e") Object.defineProperty(fn, name, { get: () => inner[name] });
    options.require = fn;
  });
  const update: Record<string, unknown> = {};
  win.webpackHotUpdatecompat_cra5_react18 = (_chunkId: string, more: Record<string, unknown>) => {
    slot?.scripts(more);
    Object.assign(update, more);
  };
  const exports = req(APP_ID);
  page.currentScript = null;
  return {
    req,
    exports,
    /** A hot update script calls the global, then HMR puts the new factories in the table and runs the module again. */
    hot(factory: (...a: never[]) => void, script = HOT) {
      page.currentScript = { src: script };
      (win.webpackHotUpdatecompat_cra5_react18 as (id: string, m: object) => void)("main", { [APP_ID]: factory });
      page.currentScript = null;
      modules[APP_ID] = update[APP_ID];
      delete cache[APP_ID];
      return req(APP_ID);
    },
  };
}

/** The proxy's versions service, answering with `files`. */
const versions = (files: Record<string, string>): SourceVersions => ({
  available: true,
  current: (file) => (file in files ? hashSource(files[file]!) : null),
  validSince: () => 0,
  clock: () => 0,
  invalidate() {},
  onUpdate: () => () => {},
});

function hostFiber(props: Props, kind: 18 | 19, source?: unknown) {
  const el = document.createElement("h1");
  document.body.append(el);
  const fiber: Record<string, unknown> = {
    tag: 5,
    type: "h1",
    stateNode: el,
    memoizedProps: props,
    return: null,
    child: null,
    sibling: null,
    alternate: null,
    _debugOwner: null,
  };
  if (kind === 18) fiber._debugSource = source;
  (el as unknown as Win)["__reactProps$t"] = props;
  (el as unknown as Win)["__reactFiber$t"] = fiber;
  return fiber;
}

/**
 * The proxy's answer for CRA's module texts (`POST /__inspa/source-text`, packages/cli/src/proxy/source-text.ts,
 * where the version check is tested): the text of `src/App.tsx` in the bundle, and in the hot update.
 */
function craScripts(bundleText: string, hotText?: string) {
  const texts: Record<string, string> = { [BUNDLE]: bundleText, ...(hotText !== undefined ? { [HOT]: hotText } : {}) };
  const asked: string[] = [];
  const loader = createServedTextLoader(async (url, init) => {
    const body = JSON.parse(init.body) as { script: string; file: string; code: string };
    asked.push(`${url} ${body.script} ${body.file}`);
    const text = body.file === "src/App.tsx" && body.code.length > 0 ? texts[body.script] : undefined;
    return { ok: text !== undefined, json: async () => ({ text }) };
  });
  return { loader, asked };
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("webpack outside Next (#1614)", () => {
  it("the proxy's statement hands `__webpack_require__` over; HMR's interceptor, after the capture's, still hands the module `require.d`", () => {
    const capture = installCapture(window);
    const wp = startWebpack(fakeJsxRuntime(true), plainFactory(APP, { className: "title" }));
    expect(wp.exports.d).toBe("function");
    const element = (wp.exports.render as () => { props: Props; _source: unknown })();
    expect(capture.via).toBe("webpack");
    const module = capture.moduleOfSource(element._source)!;
    expect(module).toMatchObject({ url: APP_ID, factory: wp.req.m[APP_ID as keyof object], chunk: BUNDLE });
    // No map in the factory's text: its text is asked of the proxy.
    expect(carriedMap(module)).toBeNull();
    expect(needsServedText(module)).toBe(true);
  });

  it("an eval devtool: the factory's own map is used, with webpack's `webpack://<name>/./src/...?hash` source", () => {
    const capture = installCapture(window);
    const wp = startWebpack(fakeJsxRuntime(true), evalFactory(APP, { className: "title" }));
    const element = (wp.exports.render as () => { props: Props; _source: unknown })();
    const module = capture.moduleOfSource(element._source)!;
    const where = h1Arg(APP);
    expect(versionText(carriedMap(module)!, "src/App.tsx", ROOT, where.lineNumber, where.columnNumber)).toEqual({
      contentHash: hashSource(APP),
      mark: sourceMark(APP, where.lineNumber, where.columnNumber),
    });
  });

  it("an eval devtool: a module's own map is read after the page's load, not while it loads", async () => {
    let state = "loading";
    Object.defineProperty(document, "readyState", { configurable: true, get: () => state });
    try {
      installCapture(window);
      const wp = startWebpack(fakeJsxRuntime(true), evalFactory(APP, { className: "title" }));
      const element = (wp.exports.render as () => { props: Props; _source: unknown })();
      setSourceVersions(window, versions({ "src/App.tsx": APP }));
      const reader = createReact18Reader({ served: craScripts(APP).loader });
      const updated = new Promise<void>((resolve) => reader.onUpdate!(() => resolve()));
      const fiber = hostFiber(element.props, 18, element._source);
      expect(reader.read(fiber, ROOT)).toBeNull();
      expect(reader.miss!(fiber, ROOT)).toBe("pending");
      state = "complete";
      window.dispatchEvent(new Event("load"));
      await updated;
      expect(reader.read(fiber, ROOT)).toMatchObject({ file: "src/App.tsx", line: 4, column: 7, mark: sourceMark(APP, 4, 7) });
    } finally {
      delete (document as unknown as Win).readyState;
    }
  });

  it("React 18 on CRA: a mark from the text the proxy gives, stale once the file changes, right for the hot update's version", async () => {
    installCapture(window);
    const wp = startWebpack(fakeJsxRuntime(true), plainFactory(APP, { className: "title" }));
    const before = (wp.exports.render as () => { props: Props; _source: unknown })();
    setSourceVersions(window, versions({ "src/App.tsx": APP }));
    const { loader, asked } = craScripts(APP, APP_MOVED);
    const reader = createReact18Reader({ served: loader });
    const fiber = hostFiber(before.props, 18, before._source);
    expect(reader.read(fiber, ROOT)).toBeNull(); // the proxy is being asked
    await settle();
    expect(reader.read(fiber, ROOT)).toMatchObject({ file: "src/App.tsx", line: 4, column: 7, mark: sourceMark(APP, 4, 7) });
    expect(asked).toEqual([`/__inspa/source-text ${BUNDLE} src/App.tsx`]);

    // A line is added above: the old element is stale; the hot update's version is read through the update's own map.
    setSourceVersions(window, versions({ "src/App.tsx": APP_MOVED }));
    expect(reader.read(hostFiber(before.props, 18, before._source), ROOT)).toBe("stale");
    const after = (wp.hot(plainFactory(APP_MOVED, { className: "title", v: 2 })).render as () => { props: Props; _source: unknown })();
    const moved = hostFiber(after.props, 18, after._source);
    reader.read(moved, ROOT);
    await settle();
    expect(reader.read(moved, ROOT)).toMatchObject({ file: "src/App.tsx", line: 5, column: 7, mark: sourceMark(APP_MOVED, 5, 7) });
    expect(asked).toEqual([`/__inspa/source-text ${BUNDLE} src/App.tsx`, `/__inspa/source-text ${HOT} src/App.tsx`]);
  });

  it("numbers that do not point at a tag in the version's text get no location (never a guess)", async () => {
    installCapture(window);
    // A transform that left the column out: the reader's column 1 is the start of the line, where no `<h1` is.
    const noColumn = function (module: { exports: Record<string, unknown> }, _e: unknown, require: (id: string) => Record<string, unknown>) {
      const rt = require(RUNTIME_ID);
      const { fileName, lineNumber } = h1Arg(APP);
      module.exports.render = () => (rt.jsxDEV as (...a: unknown[]) => unknown)("h1", { id: "x" }, undefined, false, { fileName, lineNumber });
    };
    const wp = startWebpack(fakeJsxRuntime(true), noColumn);
    const element = (wp.exports.render as () => { props: Props; _source: unknown })();
    setSourceVersions(window, versions({ "src/App.tsx": APP }));
    const { loader } = craScripts(APP);
    const reader = createReact18Reader({ served: loader });
    const fiber = hostFiber(element.props, 18, element._source);
    reader.read(fiber, ROOT);
    await settle();
    expect(reader.read(fiber, ROOT)).toBe("stale");
  });

  it("React 19 on a webpack app: the source argument, checked against the text the proxy gives", async () => {
    const capture = installCapture(window);
    const wp = startWebpack(fakeJsxRuntime(false), plainFactory(APP, { className: "title" }));
    const element = (wp.exports.render as () => { props: Props })();
    expect(capture.lookup(element.props)!.module.chunk).toBe(BUNDLE);
    setSourceVersions(window, versions({ "src/App.tsx": APP }));
    const { loader } = craScripts(APP);
    const reader = createReact19Reader({ served: loader });
    const fiber = hostFiber(element.props, 19);
    expect(reader.miss!(fiber, ROOT)).toBe("pending");
    await settle();
    expect(reader.read(fiber, ROOT)).toMatchObject({ file: "src/App.tsx", line: 4, column: 7, mark: sourceMark(APP, 4, 7) });
  });

  it("#851 React 19 on a deployed preview: a name outside the clone is noted for the proxy; read against the build's folder it is the clone's file", async () => {
    // The preview was built in ROOT (`/vercel/path0` on a host); the clone is elsewhere. React 19 has no `_debugSource`.
    const CLONE = "/home/me/clone";
    forgetNotedOutside();
    installCapture(window);
    const wp = startWebpack(fakeJsxRuntime(false), plainFactory(APP, { className: "title" }));
    const element = (wp.exports.render as () => { props: Props })();
    setSourceVersions(window, versions({ "src/App.tsx": APP }));
    const { loader } = craScripts(APP);
    const reader = createReact19Reader({ served: loader });
    const fiber = hostFiber(element.props, 19);
    expect(reader.read(fiber, CLONE)).toBeNull();
    expect(recordedOutside(document, CLONE)).toBe(`${ROOT}/src/App.tsx`);
    // Once the proxy has said where the page was built, the same call site is a file of the clone, checked as usual
    // (not the outside answer kept from the first read: that would be stale).
    expect(reader.miss!(fiber, ROOT)).toBe("pending");
    await settle();
    expect(reader.read(fiber, ROOT)).toMatchObject({ file: "src/App.tsx", line: 4, column: 7, mark: sourceMark(APP, 4, 7) });
    forgetNotedOutside();
  });

  it("the hook takes a runtime once, and nothing that is not a webpack runtime", () => {
    installCapture(window);
    const hook = (win.__INSPA_R19__ as Record<symbol, (r: unknown, s: string) => unknown>)[Symbol.for("inspa.webpack")]!;
    expect(Object.getOwnPropertyDescriptor(win.__INSPA_R19__, Symbol.for("inspa.webpack"))?.enumerable).toBe(false);
    expect(hook(null, BUNDLE)).toBeNull();
    expect(hook({ i: [] }, BUNDLE)).toBeNull(); // not a function
    const req = Object.assign(function () {}, { m: {}, c: {}, i: [] as unknown[] });
    expect(hook(req, BUNDLE)).not.toBeNull();
    expect(hook(req, BUNDLE)).toBeNull(); // already hooked
    expect(req.i).toHaveLength(1);
  });
});

describe("reading a script's map: bounded, and nothing when it cannot be read (#1614)", () => {
  const map = JSON.stringify({ version: 3, sources: [`${ROOT}/src/App.tsx`], sourcesContent: [APP], mappings: "AAAA" });
  const answer = (body: string, headers: Record<string, string> = {}) => ({
    ok: true,
    text: async () => body,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
  });

  it("a map in the script itself (inline), or next to it", async () => {
    const inline = createMapLoader(async () => answer(`x\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString("base64")}`));
    expect((await inline.load(BUNDLE))?.contentHashes).toEqual([hashSource(APP)]);
    const beside = createMapLoader(async (url) => (url === BUNDLE ? answer("x\n//# sourceMappingURL=bundle.js.map") : answer(map)));
    expect((await beside.load(BUNDLE))?.contentHashes).toEqual([hashSource(APP)]);
  });

  it("no map, a missing map, a refused (cross-origin) request: null", async () => {
    expect(await createMapLoader(async () => answer("no comment")).load(BUNDLE)).toBeNull();
    expect(
      await createMapLoader(async (url) => (url === BUNDLE ? answer("x\n//# sourceMappingURL=bundle.js.map") : { ok: false, text: async () => "" })).load(
        BUNDLE,
      ),
    ).toBeNull();
    expect(
      await createMapLoader(async () => Promise.reject(new TypeError("Failed to fetch"))).load("http://other.example:9000/static/js/bundle.js"),
    ).toBeNull();
  });

  it("a map bigger than the cap is not read: by its Content-Length, or by what came", async () => {
    let read = false;
    const declared = createMapLoader(async (url) =>
      url === BUNDLE
        ? answer("x\n//# sourceMappingURL=bundle.js.map")
        : { ...answer(map, { "content-length": String(MAX_MAP_BYTES + 1) }), text: async () => ((read = true), map) },
    );
    expect(await declared.load(BUNDLE)).toBeNull();
    expect(read).toBe(false);
    const big = { length: MAX_MAP_BYTES + 1 } as unknown as string; // what a body that size reports, without making one
    const undeclared = createMapLoader(async (url) => (url === BUNDLE ? answer("x\n//# sourceMappingURL=bundle.js.map") : { ok: true, text: async () => big }));
    expect(await undeclared.load(BUNDLE)).toBeNull();
  });

  it("a request that takes longer than the timeout is aborted: null", async () => {
    vi.useFakeTimers();
    try {
      const loader = createMapLoader(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      );
      const pending = loader.load(BUNDLE);
      await vi.advanceTimersByTimeAsync(MAP_TIMEOUT_MS + 1);
      expect(await pending).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the proxy is asked after the page's load, once per module version and file, and a refusal is no text", async () => {
    let state = "loading";
    Object.defineProperty(document, "readyState", { configurable: true, get: () => state });
    try {
      const asked: string[] = [];
      const loader = createServedTextLoader(async (_url, init) => {
        const body = JSON.parse(init.body) as { file: string };
        asked.push(body.file);
        return body.file === "src/App.tsx" ? { ok: true, json: async () => ({ text: APP }) } : { ok: false, json: async () => ({ reason: "no-text" }) };
      });
      const module = { url: APP_ID, factory: function () {}, chunk: BUNDLE };
      const first = loader.load(module, "src/App.tsx");
      const missing = loader.load(module, "src/Other.tsx");
      await new Promise((r) => setTimeout(r, 10));
      expect(asked).toEqual([]);
      state = "complete";
      window.dispatchEvent(new Event("load"));
      expect((await first)?.contentHashes).toEqual([hashSource(APP)]);
      expect(await missing).toBeNull();
      expect(await loader.load(module, "src/App.tsx")).toBe(await first);
      expect(asked).toEqual(["src/App.tsx", "src/Other.tsx"]);
    } finally {
      delete (document as unknown as Win).readyState;
    }
  });
});
