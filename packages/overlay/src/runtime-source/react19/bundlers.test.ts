// @vitest-environment jsdom
/**
 * The capture on Next's two bundlers (#1530, #1614), without a browser: fake webpack and Turbopack
 * runtimes built from the shapes the spike's probe hooks (packages/cli/test/fixtures/compat/
 * spike-react19/probe.js) and from the runtimes themselves (webpack 5's `__webpack_require__.i`,
 * Turbopack's shared `Context.prototype` and `TURBOPACK_CHUNK_UPDATE_LISTENERS`). Then the React 19
 * and React 18 readers on what the capture kept.
 */
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { carriedMap, sourceFileOf, versionText } from "../bundled.js";
import { hashSource, sourceMark } from "../hash.js";
import { createReact18Reader } from "../react18.js";
import { setSourceVersions, type SourceVersions } from "../versions.js";
import { installCapture, type Capture } from "./capture.js";
import { createMapLoader } from "./maps.js";
import { createReact19Reader } from "./reader.js";
import { clearBundlerGlobals } from "../test/page-globals.js";

const ROOT = "/Users/dev/app";
type Win = Record<string, unknown>;
type Props = Record<string, unknown>;
const win = window as unknown as Win;
const GLOBALS = ["__INSPA_R19__", "__REACT_DEVTOOLS_GLOBAL_HOOK__", "webpackChunk_N_E", "TURBOPACK", "TURBOPACK_CHUNK_UPDATE_LISTENERS"];

// A capture of another file's test must not be replayed here, nor this one's there (`isolate: false`).
beforeEach(() => clearBundlerGlobals());

afterEach(() => {
  clearBundlerGlobals();
  for (const name of GLOBALS) delete win[name];
  setSourceVersions(window, null);
  document.body.innerHTML = "";
});

const b64 = (text: string) => Buffer.from(text).toString("base64");
const mapOf = (source: string, text: string) => JSON.stringify({ version: 3, sources: [source], sourcesContent: [text], mappings: "AAAA" });

/** A React development runtime's `jsxDEV`, enough of it: React 18 keeps the source argument as `_source`. */
const fakeJsxRuntime = (react18 = false) => ({
  Fragment: Symbol.for("react.fragment"),
  jsxDEV: (type: unknown, props: Props, _key?: unknown, _isStatic?: unknown, source?: unknown) => ({ type, props, ...(react18 ? { _source: source } : {}) }),
});

const FILE_A = ["export function A() {", '  return <h1 className="title">Hello</h1>;', "}", ""].join("\n");
const FILE_A_MOVED = ["export function A() {", "  // a line above", '  return <h1 className="title">Hello</h1>;', "}", ""].join("\n");
const sourceArg = (text: string, file = `${ROOT}/src/A.tsx`) => {
  const line = text.split("\n").findIndex((l) => l.includes("<h1")) + 1;
  return { fileName: file, lineNumber: line, columnNumber: text.split("\n")[line - 1]!.indexOf("<h1") + 1 };
};

// ── webpack ──

const RUNTIME_ID = "(pages-dir-browser)/./node_modules/react/jsx-dev-runtime.js";
const APP_ID = "(pages-dir-browser)/./src/A.tsx";

/**
 * A webpack module factory as Next's development build makes it: the module's code is a string that
 * is evaluated, and ends with its source map as a `data:` URL.
 */
function appFactory(text: string, props: Props) {
  const code = [
    `var rt = __webpack_require__(${JSON.stringify(RUNTIME_ID)});`,
    `module.exports.render = function () { return (0, rt.jsxDEV)("h1", props, undefined, false, ${JSON.stringify(sourceArg(text))}, this); };`,
    `module.exports.d = typeof __webpack_require__.d;`,
    `//# sourceURL=webpack-internal:///${APP_ID}`,
    `//# sourceMappingURL=data:application/json;charset=utf-8;base64,${b64(mapOf("webpack://_N_E/./src/A.tsx?1234", text))}`,
  ].join("\n");

  return new Function("props", `return function (module, exports, __webpack_require__) { eval(${JSON.stringify(code)}); };`)(props) as (
    ...args: unknown[]
  ) => void;
}

/** webpack 5's runtime, as much as the capture meets: the module table, `.i` interceptors, the chunk array replayed at start. */
function startWebpack(w: Win, runtime: object) {
  const cache: Record<string, { id: string; exports: Record<string, unknown> }> = {};
  const modules: Record<string, (...args: unknown[]) => void> = {
    [RUNTIME_ID]: (module) => void ((module as { exports: unknown }).exports = runtime),
  };
  const req = ((id: string) => {
    if (cache[id]) return cache[id]!.exports;
    const module = (cache[id] = { id, exports: {} });
    const options = { id, module, factory: modules[id]!, require: req };
    for (const handler of req.i) handler(options);
    options.factory.call(module.exports, module, module.exports, options.require);
    return module.exports;
  }) as unknown as ((id: string) => Record<string, unknown>) & { m: typeof modules; i: ((o: unknown) => void)[]; d: () => void };
  req.m = modules;
  req.i = [];
  req.d = () => {};
  // HMR's own interceptor is there first and replaces `require` (webpack's createRequire)
  req.i.push((options) => {
    const o = options as { require: typeof req };
    const inner = o.require;
    const fn = ((id: string) => inner(id)) as typeof req;
    for (const name of Object.keys(inner)) Object.defineProperty(fn, name, { get: () => (inner as unknown as Record<string, unknown>)[name] });
    o.require = fn;
  });
  const chunks = (w.webpackChunk_N_E as unknown[] | undefined) ?? [];
  for (const chunk of chunks) (chunk as [unknown, unknown, ((r: unknown) => void) | undefined])[2]?.(req);
  return {
    req,
    load(id: string, factory: (...args: unknown[]) => void) {
      modules[id] = factory;
      return req(id);
    },
    /** A hot update: the new factory replaces the old one and the module runs again. */
    hot(id: string, factory: (...args: unknown[]) => void) {
      modules[id] = factory;
      delete cache[id];
      return req(id);
    },
  };
}

describe("webpack (#1530, #1614)", () => {
  it("each module version gets a jsxDEV of its own, and its calls know the factory that carries its text", () => {
    const capture = installCapture(window);
    const wp = startWebpack(win, fakeJsxRuntime());
    const props = { className: "title" };
    const app = wp.load(APP_ID, appFactory(FILE_A, props));
    expect(app.d).toBe("function"); // `__webpack_require__.d` still reaches the module through the wrapper
    const element = (app.render as () => { props: Props })();
    expect(capture.via).toBe("webpack");
    const call = capture.lookup(element.props)!;
    expect(call.source).toEqual(sourceArg(FILE_A));
    expect(call.module.url).toBe(APP_ID);
    expect(call.module.factory).toBe(wp.req.m[APP_ID]);

    // The factory's text carries the version's text.
    const map = carriedMap(call.module)!;
    expect(versionText(map, "src/A.tsx", ROOT, 2, 10)).toEqual({ contentHash: hashSource(FILE_A), mark: sourceMark(FILE_A, 2, 10) });
  });

  it("a hot update: the new version's calls carry the new factory, and the old element keeps the old one", () => {
    const capture = installCapture(window);
    const wp = startWebpack(win, fakeJsxRuntime());
    const before = (wp.load(APP_ID, appFactory(FILE_A, { v: 1 })).render as () => { props: Props })();
    const after = (wp.hot(APP_ID, appFactory(FILE_A_MOVED, { v: 2 })).render as () => { props: Props })();
    const old = capture.lookup(before.props)!.module;
    const now = capture.lookup(after.props)!.module;
    expect(old.factory).not.toBe(now.factory);
    expect(versionText(carriedMap(old)!, "src/A.tsx", ROOT, 2, 10)!.contentHash).toBe(hashSource(FILE_A));
    expect(versionText(carriedMap(now)!, "src/A.tsx", ROOT, 3, 10)!.contentHash).toBe(hashSource(FILE_A_MOVED));
  });

  it("code that reads jsxDEV off the runtime itself has no module, and node_modules are not wrapped", () => {
    const capture = installCapture(window);
    const runtime = fakeJsxRuntime();
    const wp = startWebpack(win, runtime);
    const lib = wp.load("(pages-dir-browser)/./node_modules/ui/index.js", (module, _e, require) => {
      (module as { exports: unknown }).exports = (require as (id: string) => unknown)(RUNTIME_ID);
    });
    expect(lib).toBe(runtime); // the exports themselves, not a view
    const element = (runtime.jsxDEV as (...a: unknown[]) => { props: Props })("div", { id: "x" }, undefined, false, sourceArg(FILE_A));
    expect(capture.lookup(element.props)!.module).toEqual({ url: null });
  });

  it("leaves React's cap on stacks in place: the argument needs none, and a stack per element costs a render many times over", () => {
    for (const via of ["webpack", "turbopack", "vite"]) {
      const fake: Win = {};
      const capture = installCapture(fake as unknown as Window);
      const shared = { recentlyCreatedOwnerStacks: 7 };
      (fake.__REACT_DEVTOOLS_GLOBAL_HOOK__ as { inject(r: unknown): void }).inject({ currentDispatcherRef: shared });
      capture.wrap(fakeJsxRuntime(), via);
      expect([via, shared.recentlyCreatedOwnerStacks, capture.capLifted]).toEqual(via === "vite" ? [via, 0, true] : [via, 7, false]);
    }
  });

  it("is still one self-contained function with the bundler hooks in it", () => {
    const fake: Win = {};
    const api = vm.runInNewContext(`(${installCapture.toString()})(win)`, { win: fake }) as Capture;
    expect(typeof api.lookup).toBe("function");
    expect(Array.isArray(fake.webpackChunk_N_E)).toBe(true);
  });
});

// ── Turbopack ──

const TURBO_RUNTIME_ID = "[project]/node_modules/next/dist/compiled/react/jsx-dev-runtime.js [app-client] (ecmascript)";
const TURBO_APP_ID = "[project]/src/A.tsx [app-client] (ecmascript)";
const CHUNK_URL = "http://localhost:3000/_next/static/chunks/src_A_tsx_abc._.js";

/** A module factory as Turbopack writes it: it imports through its context (`__turbopack_context__.i`). */
const turboAppFactory = (text: string, props: Props, runtimeId = TURBO_RUNTIME_ID) =>
  function (ctx: { i(id: string): Record<string, unknown>; m: { exports: Record<string, unknown> } }) {
    const rt = ctx.i(runtimeId);
    ctx.m.exports.render = () => (rt.jsxDEV as (...a: unknown[]) => unknown)("h1", props, undefined, false, sourceArg(text, "[project]/src/A.tsx"));
  };

/**
 * Turbopack's browser development runtime, as much as the capture meets: chunks pushed onto
 * `globalThis.TURBOPACK` (queued ones first), modules run with a `Context` whose prototype holds
 * `i` and `r`, and chunk lists subscribe to updates through `TURBOPACK_CHUNK_UPDATE_LISTENERS`.
 */
function startTurbopack(w: Win, runtime: object) {
  const factories = new Map<string, (...args: unknown[]) => unknown>();
  const cache = new Map<string, { id: string; exports: Record<string, unknown>; ns?: object }>();
  function Context(this: { m: unknown }, m: unknown) {
    this.m = m;
  }
  const instantiate = (id: string) => {
    const module = { id, exports: {} as Record<string, unknown> };
    cache.set(id, module);
    factories.get(id)!.call(module.exports, new (Context as unknown as new (m: unknown) => object)(module), module, module.exports);
    return module;
  };
  Context.prototype.i = function (this: unknown, id: string) {
    const module = cache.get(id) ?? instantiate(id);
    if (!module.ns) {
      const ns = Object.create(null);
      for (const key of Object.keys(module.exports)) Object.defineProperty(ns, key, { enumerable: true, get: () => module.exports[key] });
      module.ns = ns;
    }
    return module.ns;
  };
  Context.prototype.r = function (this: unknown, id: string) {
    return (cache.get(id) ?? instantiate(id)).exports;
  };
  void runtime;
  const register = (chunk: unknown[]) => {
    for (let i = 1; i < chunk.length; i++) {
      const item = chunk[i];
      if (typeof item === "function") {
        let j = i - 1;
        while (j >= 1 && typeof chunk[j] !== "function") {
          if (!factories.has(chunk[j] as string)) factories.set(chunk[j] as string, item as (...a: unknown[]) => unknown);
          j--;
        }
      } else if (item && typeof item === "object") {
        for (const [id, factory] of Object.entries(item)) if (!factories.has(id)) factories.set(id, factory as (...a: unknown[]) => unknown);
      }
    }
  };
  const queued = (w.TURBOPACK as unknown[][] | undefined) ?? [];
  w.TURBOPACK = { push: register };
  for (const chunk of queued) register(chunk);
  w.TURBOPACK_CHUNK_UPDATE_LISTENERS ??= [];
  let apply: ((update: unknown) => void) | null = null;
  (w.TURBOPACK_CHUNK_UPDATE_LISTENERS as { push(e: unknown): void }).push([
    "static/chunks/list.js",
    (update: { instruction: { merged: { entries: Record<string, { code: string; map?: string }> }[] } }) => {
      for (const part of update.instruction.merged) {
        for (const [id, entry] of Object.entries(part.entries)) {
          // Turbopack evaluates the entry's code; here the code is the factory itself.
          factories.set(id, (entry as unknown as { factory: (...a: unknown[]) => unknown }).factory);
          cache.delete(id);
        }
      }
    },
  ]);
  // Next's HMR client takes the queue over and replaces the global (`{ push }`).
  const list = w.TURBOPACK_CHUNK_UPDATE_LISTENERS as unknown[];
  const subscribed: ((u: unknown) => void)[] = list.map((e) => (e as [string, (u: unknown) => void])[1]);
  w.TURBOPACK_CHUNK_UPDATE_LISTENERS = { push: (e: [string, (u: unknown) => void]) => void subscribed.push(e[1]) };
  apply = (update) => subscribed.forEach((cb) => cb(update));
  return {
    load: (id: string) => (cache.get(id) ?? instantiate(id)).exports,
    hot(id: string, factory: (...a: unknown[]) => unknown, map: string | undefined) {
      apply!({
        type: "partial",
        instruction: { type: "ChunkListUpdate", merged: [{ type: "EcmascriptMergedUpdate", entries: { [id]: { code: "(…)", url: "x", map, factory } } }] },
      });
      return instantiate(id).exports;
    },
  };
}

const chunkScript = { src: CHUNK_URL };
/** What a Turbopack chunk does when it loads. */
const pushChunk = (chunk: unknown[]) => ((win.TURBOPACK as { push(c: unknown): void } | undefined) || (win.TURBOPACK = [])).push(chunk);
/** The factory of the `react/jsx-dev-runtime` module, in a chunk of its own. */
const runtimeChunk = (runtime: object) => [
  { src: "http://localhost:3000/_next/static/chunks/react.js" },
  TURBO_RUNTIME_ID,
  (ctx: { m: { exports: unknown } }) => void (ctx.m.exports = runtime),
];

describe("Turbopack (#1530)", () => {
  for (const [format, chunk] of [
    ["Next 16 and 15.5 (id, factory, …)", (f: unknown, rt: object) => [chunkScript, TURBO_APP_ID, f, TURBO_RUNTIME_ID, runtimeChunk(rt)[2]]],
    ["Next 15 ({ id: factory })", (f: unknown, rt: object) => [chunkScript, { [TURBO_APP_ID]: f, [TURBO_RUNTIME_ID]: runtimeChunk(rt)[2] }]],
  ] as const) {
    for (const when of ["before", "after"] as const) {
      it(`${format}, the hook installed ${when} the chunk array exists: a module's calls know the chunk it came in`, () => {
        const props = { className: "title" };
        const runtime = fakeJsxRuntime();
        if (when === "after") win.TURBOPACK = [chunk(turboAppFactory(FILE_A, props), runtime)];
        const capture = installCapture(window);
        if (when === "before") pushChunk(chunk(turboAppFactory(FILE_A, props), runtime));
        const tp = startTurbopack(win, runtime);
        const element = (tp.load(TURBO_APP_ID).render as () => { props: Props })();
        expect(capture.via).toBe("turbopack");
        const call = capture.lookup(element.props)!;
        expect(call.module).toEqual({ url: TURBO_APP_ID, chunk: CHUNK_URL });
        expect(call.source).toEqual(sourceArg(FILE_A, "[project]/src/A.tsx"));
      });
    }
  }

  it("knows the runtime of an app that uses Next's experimental React", () => {
    const id = TURBO_RUNTIME_ID.replace("/react/", "/react-experimental/");
    const props = { className: "title" };
    const capture = installCapture(window);
    pushChunk([chunkScript, id, runtimeChunk(fakeJsxRuntime())[2]]);
    pushChunk([chunkScript, TURBO_APP_ID, turboAppFactory(FILE_A, props, id)]);
    const element = (startTurbopack(win, {}).load(TURBO_APP_ID).render as () => { props: Props })();
    expect(capture.lookup(element.props)!.module).toEqual({ url: TURBO_APP_ID, chunk: CHUNK_URL });
  });

  it("a hot update: the module that runs again knows the map the update brought", () => {
    const capture = installCapture(window);
    pushChunk(runtimeChunk(fakeJsxRuntime()));
    pushChunk([chunkScript, TURBO_APP_ID, turboAppFactory(FILE_A, { v: 1 })]);
    const tp = startTurbopack(win, {});
    const before = (tp.load(TURBO_APP_ID).render as () => { props: Props })();
    const map = mapOf("turbopack:///[project]/src/A.tsx", FILE_A_MOVED);
    const after = (tp.hot(TURBO_APP_ID, turboAppFactory(FILE_A_MOVED, { v: 2 }), map).render as () => { props: Props })();
    expect(capture.lookup(before.props)!.module).toEqual({ url: TURBO_APP_ID, chunk: CHUNK_URL });
    const now = capture.lookup(after.props)!.module;
    expect(now).toEqual({ url: TURBO_APP_ID, map });
    expect(versionText(carriedMap(now)!, "src/A.tsx", ROOT, 3, 10)).toEqual({ contentHash: hashSource(FILE_A_MOVED), mark: sourceMark(FILE_A_MOVED, 3, 10) });
  });
});

describe("sourceFileOf", () => {
  it("reads webpack's and Turbopack's names of a source", () => {
    expect(sourceFileOf("webpack://_N_E/./components/ui/Badge.tsx?3f1a", ROOT)).toBe("components/ui/Badge.tsx");
    expect(sourceFileOf(`webpack://_N_E/${ROOT}/pages/index.tsx`, ROOT)).toBe("pages/index.tsx");
    expect(sourceFileOf("webpack://_N_E/../outside/A.tsx", ROOT)).toBeNull();
    expect(sourceFileOf("turbopack:///[project]/src/A.tsx", ROOT)).toBe("src/A.tsx");
    expect(sourceFileOf(`${ROOT}/src/A.tsx`, ROOT)).toBe("src/A.tsx");
    expect(sourceFileOf("webpack://_N_E/./node_modules/react/index.js", ROOT)).toBeNull();
  });
});

// ── the readers ──

/** The versions service of a proxied page, answering with `files` (relative path → text). */
function versions(files: Record<string, string>): SourceVersions {
  return {
    available: true,
    current: (file) => (file in files ? hashSource(files[file]!) : null),
    validSince: () => 0,
    clock: () => 0,
    invalidate() {},
    onUpdate: () => () => {},
  };
}

/** A host fiber of `kind` with its DOM node, for an element whose props are `props`. */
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

describe("the React 19 reader on webpack (#1530)", () => {
  function pageWith(text: string) {
    installCapture(window);
    const wp = startWebpack(win, fakeJsxRuntime());
    const element = (wp.load(APP_ID, appFactory(text, { className: "title" })).render as () => { props: Props })();
    return { wp, element };
  }

  it("gives the source argument with the mark of the version's text, and no source map is fetched", () => {
    const { element } = pageWith(FILE_A);
    setSourceVersions(window, versions({ "src/A.tsx": FILE_A }));
    const asked: string[] = [];
    const reader = createReact19Reader({ maps: createMapLoader(async (url) => (asked.push(url), { ok: false, text: async () => "" })) });
    const fiber = hostFiber(element.props, 19);
    expect(reader.read(fiber, ROOT)).toMatchObject({ file: "src/A.tsx", line: 2, column: 10, mark: sourceMark(FILE_A, 2, 10) });
    expect(reader.miss!(fiber, ROOT)).toBeNull();
    expect(asked).toEqual([]);
  });

  it("is stale when the file changed since that version, and right again for the version a hot update brings", () => {
    const { wp, element } = pageWith(FILE_A);
    setSourceVersions(window, versions({ "src/A.tsx": FILE_A_MOVED }));
    const reader = createReact19Reader();
    expect(reader.read(hostFiber(element.props, 19), ROOT)).toBe("stale");
    const after = (wp.hot(APP_ID, appFactory(FILE_A_MOVED, { className: "title", v: 2 })).render as () => { props: Props })();
    expect(reader.read(hostFiber(after.props, 19), ROOT)).toMatchObject({ file: "src/A.tsx", line: 3, column: 10, mark: sourceMark(FILE_A_MOVED, 3, 10) });
  });

  it("no argument: no-argument; numbers with no tag in the text, or a call with no module: no-map; never a guess", () => {
    const capture = installCapture(window) as Capture;
    const wp = startWebpack(win, fakeJsxRuntime());
    wp.load(APP_ID, appFactory(FILE_A, {}));
    setSourceVersions(window, versions({ "src/A.tsx": FILE_A }));
    const reader = createReact19Reader();
    const factory = wp.req.m[APP_ID];
    // A call that reached the runtime's own jsxDEV (no module version known).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const runtime = { jsxDEV: (t: unknown, p: Props) => ({ type: t, props: p }) } as any;
    capture.wrap(runtime, "webpack");
    const make = (source: unknown) => {
      const props = { id: Math.random() };
      runtime.jsxDEV("h1", props, undefined, false, source);
      return hostFiber(props, 19);
    };
    expect(reader.miss!(make(undefined), ROOT)).toBe("no-argument");
    expect(reader.miss!(make(sourceArg(FILE_A)), ROOT)).toBe("no-map");
    expect(reader.read(make(sourceArg(FILE_A)), ROOT)).toBeNull();
    // the version's text has no `<` at the place the argument names
    const wrong = { ...sourceArg(FILE_A), columnNumber: 3 };
    const element = (wp.hot(APP_ID, appFactoryWith(FILE_A, wrong)).render as () => { props: Props })();
    expect(factory).not.toBe(wp.req.m[APP_ID]);
    expect(reader.miss!(hostFiber(element.props, 19), ROOT)).toBe("no-map");
    expect(reader.read(hostFiber(element.props, 19), ROOT)).toBeNull();
  });

  it("a Server Component's element (its owner is the server's description, not a fiber): server", () => {
    installCapture(window);
    const reader = createReact19Reader();
    const fiber = hostFiber({ id: "server" }, 19);
    fiber._debugOwner = { name: "Page", env: "Server", key: null, owner: null };
    expect(reader.read(fiber, ROOT)).toBeNull();
    expect(reader.miss!(fiber, ROOT)).toBe("server");
  });
});

/** Like `appFactory`, with the source argument given. */
function appFactoryWith(text: string, source: object) {
  const code = [
    `var rt = __webpack_require__(${JSON.stringify(RUNTIME_ID)});`,
    `module.exports.render = function () { return (0, rt.jsxDEV)("h1", { id: "wrong" }, undefined, false, ${JSON.stringify(source)}, this); };`,
    `//# sourceMappingURL=data:application/json;charset=utf-8;base64,${b64(mapOf("webpack://_N_E/./src/A.tsx", text))}`,
  ].join("\n");

  return new Function(`return function (module, exports, __webpack_require__) { eval(${JSON.stringify(code)}); };`)() as (...args: unknown[]) => void;
}

describe("the React 19 reader on Turbopack (#1530)", () => {
  it("a module of a chunk: its text comes from the chunk's map (one fetch per chunk); after a hot update, from the update's", async () => {
    installCapture(window);
    pushChunk(runtimeChunk(fakeJsxRuntime()));
    pushChunk([chunkScript, TURBO_APP_ID, turboAppFactory(FILE_A, { v: 1 })]);
    const tp = startTurbopack(win, {});
    const before = (tp.load(TURBO_APP_ID).render as () => { props: Props })();
    setSourceVersions(window, versions({ "src/A.tsx": FILE_A }));
    const asked: string[] = [];
    const scripts: Record<string, string> = {
      [CHUNK_URL]: "/* chunk */\n//# sourceMappingURL=src_A_tsx_abc._.js.map",
      [`${CHUNK_URL}.map`]: JSON.stringify({
        version: 3,
        sections: [{ offset: { line: 0, column: 0 }, map: JSON.parse(mapOf("turbopack:///[project]/src/A.tsx", FILE_A)) }],
      }),
    };
    const reader = createReact19Reader({
      maps: createMapLoader(async (url) => (asked.push(url), { ok: url in scripts, text: async () => scripts[url] ?? "" })),
    });
    const fiber = hostFiber(before.props, 19);
    expect(reader.read(fiber, ROOT)).toBeNull();
    expect(reader.miss!(fiber, ROOT)).toBe("pending");
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(reader.read(fiber, ROOT)).toMatchObject({ file: "src/A.tsx", line: 2, column: 10, mark: sourceMark(FILE_A, 2, 10) });
    expect(asked).toEqual([CHUNK_URL, `${CHUNK_URL}.map`]);

    // The line moved down: the old element is stale, the new version's is right, from the update's map.
    setSourceVersions(window, versions({ "src/A.tsx": FILE_A_MOVED }));
    const after = (
      tp.hot(TURBO_APP_ID, turboAppFactory(FILE_A_MOVED, { v: 2 }), mapOf("turbopack:///[project]/src/A.tsx", FILE_A_MOVED)).render as () => { props: Props }
    )();
    expect(reader.read(hostFiber(before.props, 19), ROOT)).toBe("stale");
    expect(reader.read(hostFiber(after.props, 19), ROOT)).toMatchObject({ file: "src/A.tsx", line: 3, column: 10, mark: sourceMark(FILE_A_MOVED, 3, 10) });
    expect(asked).toHaveLength(2);
  });

  it("a module of an update that came without a map gets no location", () => {
    installCapture(window);
    pushChunk(runtimeChunk(fakeJsxRuntime()));
    pushChunk([chunkScript, TURBO_APP_ID, turboAppFactory(FILE_A, { v: 1 })]);
    const tp = startTurbopack(win, {});
    tp.load(TURBO_APP_ID);
    setSourceVersions(window, versions({ "src/A.tsx": FILE_A_MOVED }));
    const after = (tp.hot(TURBO_APP_ID, turboAppFactory(FILE_A_MOVED, { v: 2 }), undefined).render as () => { props: Props })();
    const reader = createReact19Reader();
    expect(reader.read(hostFiber(after.props, 19), ROOT)).toBeNull();
    expect(reader.miss!(hostFiber(after.props, 19), ROOT)).toBe("no-map");
  });
});

describe("the React 18 reader on webpack (#1614)", () => {
  it("gives a mark (so the selection carries a token), is stale after the file changes, and right for the hot-updated version", () => {
    installCapture(window);
    const wp = startWebpack(win, fakeJsxRuntime(true));
    const before = (wp.load(APP_ID, appFactory(FILE_A, { className: "title" })).render as () => { props: Props; _source: unknown })();
    setSourceVersions(window, versions({ "src/A.tsx": FILE_A }));
    const reader = createReact18Reader({ maps: createMapLoader(async () => ({ ok: false, text: async () => "" })) });
    expect(reader.read(hostFiber(before.props, 18, before._source), ROOT)).toMatchObject({
      file: "src/A.tsx",
      line: 2,
      column: 10,
      mark: sourceMark(FILE_A, 2, 10),
    });

    setSourceVersions(window, versions({ "src/A.tsx": FILE_A_MOVED }));
    expect(reader.read(hostFiber(before.props, 18, before._source), ROOT)).toBe("stale");
    const after = (wp.hot(APP_ID, appFactory(FILE_A_MOVED, { className: "title", v: 2 })).render as () => { props: Props; _source: unknown })();
    expect(reader.read(hostFiber(after.props, 18, after._source), ROOT)).toMatchObject({
      file: "src/A.tsx",
      line: 3,
      column: 10,
      mark: sourceMark(FILE_A_MOVED, 3, 10),
    });
  });
});
