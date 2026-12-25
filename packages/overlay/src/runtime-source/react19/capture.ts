/**
 * React 19 capture (#1422, decided in the runtime-source-react19 decision record): what has to be in the
 * page before React and the app's first module run.
 *
 * React 19 no longer keeps an element's source on its fiber. What is left is the element's own
 * `_debugStack` (React 19.1+, dev builds), and a fiber only ever holds the stack of the element it
 * was created from, which is stale after a hot update. So `jsxDEV` is wrapped, and every element it
 * returns is kept in a `WeakMap` under its `props` object. A DOM node's current props are on the
 * node (`__reactProps$...`), so ./reader.ts always finds the element of the latest render.
 *
 * `installCapture` is ONE SELF-CONTAINED FUNCTION: the local proxy serves its source text as a
 * classic script (`(${installCapture})(window)`, packages/cli/src/proxy/react19/early.ts), so it
 * must not use anything declared outside its own body (no imports, no module constants, no
 * helpers). capture.test.ts evaluates `installCapture.toString()` in an empty context to prove it.
 *
 * It also hears hot updates (see `Capture.onRefresh`): a location found before one may be stale after it.
 *
 * It never throws: a page whose React has another shape simply has nothing captured.
 */

/** What one wrapped `jsxDEV` call kept. */
export interface CapturedCall {
  /** The fifth argument of `jsxDEV`: `{ fileName, lineNumber, columnNumber }` from the JSX transform (used on Next, #1530). */
  source: unknown;
  /** The element the call returned. Its `_debugStack` is the stack of this render. */
  element: object;
  /** `Capture.refreshes` when the call was made: how many hot updates the page had seen by then. */
  epoch: number;
  /** The module whose code made the call. */
  module: CapturedModule;
}

/**
 * The module version a `jsxDEV` call came from. On Vite every module reads `jsxDEV` off the runtime
 * once, when it is evaluated, and keeps it; each read is answered with a wrapper of its own that
 * remembers the reader's URL (`http://host/src/A.tsx?t=1731600000000` after a hot update). So a
 * call is dated by the code that made it, not by when it was made: a function of an old version of
 * a module that is still called after a hot update (kept in state or in a ref) is known as old.
 */
export interface CapturedModule {
  /** The exact URL of the module version (Vite), the module's id (webpack, Turbopack), or null when it could not be told. */
  url: string | null;
  /**
   * webpack (#1530, #1614): the factory of the module version that made the call. Next's development
   * build evaluates each module from a string that ends with the module's source map as a `data:`
   * URL, so the factory's text carries the text the version was compiled from.
   */
  factory?: unknown;
  /** Turbopack, a module version that came with a hot update: the update's source map of it (JSON text), null when it came without one. */
  map?: string | null;
  /**
   * Turbopack, a module version that came with a chunk the page loaded: the chunk's URL (its source map is a file next to it).
   * webpack (#1614): the script the factory came in, when it is known; its map is used when the factory has none of its own.
   */
  chunk?: string;
}

/** `window.__INSPA_R19__`. */
export interface Capture {
  /**
   * Replace `jsxDEV` on a `react/jsx-dev-runtime` exports object with the capturing wrapper.
   * `via` says who found the runtime (`"vite"`: the module the proxy answers). Returns `runtime`.
   */
  wrap(runtime: unknown, via: string): unknown;
  /** The latest call that made an element with exactly this `props` object. */
  lookup(props: unknown): CapturedCall | undefined;
  /**
   * React 18 only (its elements keep the source argument as `_source`, and its fibers as
   * `_debugSource`): the module whose code made the call with exactly this source object.
   */
  moduleOfSource(source: unknown): CapturedModule | undefined;
  /** How the runtime in use was wrapped, or null when none was. */
  via: string | null;
  /** True once a renderer's cap on real stacks (10,000 a second) is lifted: its counter was reached and a runtime is wrapped for Vite (webpack and Turbopack read no stacks). */
  capLifted: boolean;
  /**
   * How many hot updates (React Fast Refresh) the page has had. A hot update replaces modules, so
   * every source location worked out before it has to be checked again (../versions.ts).
   */
  refreshes: number;
  /**
   * Call `listener` at each hot update, before React renders it: react-refresh asks every renderer
   * to `scheduleRefresh`, with any bundler, and that call is what this hears. Returns the unsubscribe function.
   */
  onRefresh(listener: () => void): () => void;
}

export function installCapture(win: Window): Capture {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- React's internals and bundler globals are untyped
  const w = win as any;
  const existing = w.__INSPA_R19__;
  if (existing && typeof existing.lookup === "function" && typeof existing.wrap === "function") return existing as Capture;

  const calls = new WeakMap<object, CapturedCall>();
  const sourceModules = new WeakMap<object, CapturedModule>();
  const wrappedRuntimes = new WeakSet<object>();
  /** True when locations come from element stacks: the runtime was wrapped for Vite. */
  const stacksRead = (): boolean => api.via === "vite";
  /** How many renderers' stack counters this holds (see `liftCap`). */
  let counters = 0;
  const refreshListeners: (() => void)[] = [];
  /**
   * The capturing wrapper of `original` for the calls of one module version. The name is how
   * ./stack.ts knows this frame. It is given as a property key, which a minifier keeps (the
   * published plugin is minified, #1734), not as the function's own binding, which it shortens.
   * React 19.3's jsxDEV declares four parameters, so the source argument is read from `arguments`.
   */
  const make = (original: (...args: unknown[]) => unknown, module: CapturedModule) => {
    const wrapped = {
      __inspaJsxDEV: function (this: unknown) {
        // eslint-disable-next-line prefer-rest-params
        const args = arguments;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const element = original.apply(this, args as any) as any;
        try {
          if (element !== null && typeof element === "object") {
            const props = element.props;
            if (props !== null && typeof props === "object") calls.set(props, { source: args[4], element, epoch: api.refreshes, module });
            const source = args[4];
            if (source !== null && typeof source === "object" && "_source" in element) sourceModules.set(source, module);
          }
        } catch {
          // an element of an unknown shape is just not captured
        }
        return element;
      },
    }.__inspaJsxDEV;
    (wrapped as unknown as { __inspa: boolean; __inspaOriginal: unknown }).__inspa = true;
    (wrapped as unknown as { __inspaOriginal: unknown }).__inspaOriginal = original;
    return wrapped;
  };

  const api: Capture = {
    via: null,
    capLifted: false,
    wrap(runtime: unknown, via: string): unknown {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rt = runtime as any;
        if (!rt || wrappedRuntimes.has(rt) || typeof rt.jsxDEV !== "function" || rt.jsxDEV.__inspa) return runtime;
        const original = rt.jsxDEV;
        const unknown = make(original, { url: null });
        if (via === "vite") {
          // Vite's modules read `jsxDEV` once, as they are evaluated (`const jsxDEV = runtime["jsxDEV"]`).
          // Each read is answered with the wrapper of the module version that reads: its URL is the
          // first frame of the stack that is not this script's.
          const byUrl = new Map<string, unknown>();
          let reads = 0;
          Object.defineProperty(rt, "jsxDEV", {
            configurable: true,
            enumerable: true,
            get() {
              // A runtime that is read at every call is not Vite's: no stack per call.
              if (++reads > 20000) return unknown;
              let url: string | null = null;
              try {
                const lines = String(new Error().stack).split("\n");
                let own: string | null = null;
                for (let i = 0; i < lines.length && url === null; i++) {
                  const m = /(?:\(|@|^at |^)([^()@\s][^()\s]*?):\d+:\d+\)?$/.exec(lines[i]!.trim());
                  if (!m) continue;
                  if (own === null) own = m[1]!;
                  else if (m[1] !== own) url = m[1]!;
                }
              } catch {
                // no stack: the reader is not known
              }
              if (url === null) return unknown;
              let wrapper = byUrl.get(url);
              if (!wrapper) byUrl.set(url, (wrapper = make(original, { url })));
              return wrapper;
            },
            set() {
              // the wrapper stays
            },
          });
        } else {
          // webpack and Turbopack: app modules read `jsxDEV` off the exports at every call. Each
          // module version is handed a view of the exports with a wrapper of its own (`viewOf`), so
          // this one only answers code that got the exports some other way: its calls have no module.
          rt.jsxDEV = unknown;
        }
        wrappedRuntimes.add(rt);
        api.via = via;
        api.capLifted = counters > 0 && stacksRead();
      } catch {
        // a frozen exports object: nothing is wrapped, and the reader reports `no-capture`
      }
      return runtime;
    },
    lookup(props: unknown): CapturedCall | undefined {
      return props !== null && typeof props === "object" ? calls.get(props) : undefined;
    },
    moduleOfSource(source: unknown): CapturedModule | undefined {
      return source !== null && typeof source === "object" ? sourceModules.get(source) : undefined;
    },
    refreshes: 0,
    onRefresh(listener: () => void): () => void {
      refreshListeners.push(listener);
      return () => {
        const at = refreshListeners.indexOf(listener);
        if (at >= 0) refreshListeners.splice(at, 1);
      };
    },
  };

  // A hot update: react-refresh calls `scheduleRefresh` on every renderer it knows, once per root,
  // right before React renders the replaced components. Renders of one update come in one task.
  let refreshTask = false;
  const refreshed = (): void => {
    if (refreshTask) return;
    refreshTask = true;
    try {
      // A macrotask, not a microtask: the calls for several roots are separate turns of react-refresh's loop.
      w.setTimeout(() => {
        refreshTask = false;
      }, 0);
    } catch {
      refreshTask = false;
    }
    api.refreshes++;
    for (const listener of refreshListeners.slice()) {
      try {
        listener();
      } catch {
        // a listener's trouble is not React's
      }
    }
  };
  const hearRefresh = (renderer: unknown): void => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const r = renderer as any;
      if (!r || typeof r.scheduleRefresh !== "function" || r.scheduleRefresh.__inspa) return;
      const schedule = r.scheduleRefresh;
      const heard = function (this: unknown) {
        refreshed();
        // eslint-disable-next-line prefer-rest-params
        return schedule.apply(this, arguments);
      };
      (heard as unknown as { __inspa: boolean }).__inspa = true;
      r.scheduleRefresh = heard;
    } catch {
      // a renderer that cannot be wrapped: hot updates are not heard, and edits are still checked by the server
    }
  };

  // React takes a real stack for the first 10,000 elements a second and hands every later one a
  // shared placeholder (`ReactSharedInternals.recentlyCreatedOwnerStacks`). Each renderer passes
  // that object to the DevTools hook as `currentDispatcherRef`, so a hook that is there before
  // React loads can make the counter read 0. No module is rewritten.
  // The counter only reads 0 once a runtime is wrapped whose locations are read from stacks (Vite):
  // on a page where nothing is captured, and on webpack and Turbopack, where the location is the
  // source argument (#1530), React counts and caps exactly as it does alone. A real stack per element
  // makes a render of 3,000 rows on Next 16 about ten times slower, for nothing.
  const liftCap = (renderer: unknown): void => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const shared = renderer ? (renderer as any).currentDispatcherRef : null;
      if (!shared || typeof shared !== "object" || !("recentlyCreatedOwnerStacks" in shared)) return;
      let count: unknown = shared.recentlyCreatedOwnerStacks;
      Object.defineProperty(shared, "recentlyCreatedOwnerStacks", {
        configurable: true,
        enumerable: true,
        get: () => (stacksRead() ? 0 : count),
        set: (value: unknown) => {
          count = value;
        },
      });
      counters++;
      api.capLifted = stacksRead();
    } catch {
      // the cap stays: elements past it have a placeholder stack and get no stamp
    }
  };
  try {
    let hook = w.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    if (!hook) {
      // The least a renderer needs to talk to a hook (the DevTools extension's, when installed, is there first).
      // A hook that lists its `renderers` also answers `getFiberRoots`, as the DevTools hook does: app
      // code that walks the renderers calls it (react-router-devtools, in epic-stack, #622).
      // runtime-source/stamper.ts `createHook` makes the same hook; keep the two in step.
      const renderers = new Map<number, unknown>();
      const roots = new Map<number, Set<unknown>>();
      const getFiberRoots = (id: number): Set<unknown> => {
        let set = roots.get(id);
        if (!set) roots.set(id, (set = new Set()));
        return set;
      };
      let nextId = 0;
      hook = {
        renderers,
        supportsFiber: true,
        inject(renderer: unknown) {
          const id = ++nextId;
          renderers.set(id, renderer);
          return id;
        },
        getFiberRoots,
        onScheduleFiberRoot() {},
        onCommitFiberRoot(id: number, root: unknown) {
          try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const element = (root as any)?.current?.memoizedState?.element;
            if (element == null) getFiberRoots(id).delete(root);
            else getFiberRoots(id).add(root);
          } catch {
            // a root of another shape: not listed
          }
        },
        onCommitFiberUnmount() {},
        onPostCommitFiberRoot() {},
      };
      Object.defineProperty(w, "__REACT_DEVTOOLS_GLOBAL_HOOK__", { value: hook, configurable: true, writable: true, enumerable: false });
    }
    const inject = hook.inject;
    hook.inject = function (this: unknown, renderer: unknown) {
      liftCap(renderer);
      hearRefresh(renderer);
      // eslint-disable-next-line prefer-rest-params
      return typeof inject === "function" ? inject.apply(this, arguments) : undefined;
    };
  } catch {
    // a frozen hook: the cap stays
  }

  // ── webpack and Turbopack (Next, #1530 and #1614) ──
  // Their modules read `jsxDEV` off the runtime's exports at every call, so who made a call is told by
  // what each module version was handed when it imported the runtime: a view of the exports whose
  // `jsxDEV` is a wrapper of that version's own. Both are hooked here, before their runtimes load.
  const isRuntimeId = (id: unknown): boolean =>
    /react(?:-experimental)?[\\/]jsx-dev-runtime(\.js)?\b/.test(String(id)) || /react-jsx-dev-runtime\.development/.test(String(id));
  const views = new WeakMap<object, object>();
  /** `exports` as `module` sees it: the same object, except that `jsxDEV` is the wrapper of `module`. */
  const viewOf = (exports: unknown, module: CapturedModule, key: object): unknown => {
    try {
      if (!exports || typeof exports !== "object") return exports;
      let view = views.get(key);
      if (view) return view;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const current = (exports as any).jsxDEV;
      if (typeof current !== "function") return exports;
      const original = current.__inspa ? current.__inspaOriginal : current;
      if (typeof original !== "function") return exports;
      view = Object.create(exports) as object;
      Object.defineProperty(view, "jsxDEV", { value: make(original, module), enumerable: true, configurable: true, writable: true });
      views.set(key, view);
      return view;
    } catch {
      return exports;
    }
  };
  const inProject = (id: unknown): boolean => !/[\\/]node_modules[\\/]/.test(String(id));

  // webpack. `__webpack_require__.i` (development builds with hot updates) is the list of module
  // execution interceptors: each one sees every module execution before it runs. `__webpack_require__`
  // is reached in one of two ways, neither of which touches anything the app's own code can see:
  //   - Next names its chunk array `webpackChunk_N_E`. An entry pushed before the runtime loads is
  //     replayed by it, and its third item is called with `__webpack_require__` before any module
  //     runs. HMR's interceptor is in the list by then, so the `require` each module is given is
  //     wrapped (`"require"` below);
  //   - any other webpack app (a hand-written config, Create React App: #1614): the local proxy adds
  //     one statement to the webpack runtime it serves, right after `__webpack_require__.i = [];`,
  //     that hands `__webpack_require__` and the runtime's script URL to `WEBPACK_HOOK` below, and
  //     keeps the answer in a variable of the runtime's own closure
  //     (packages/cli/src/proxy/webpack-runtime.ts). That is before HMR's and React Refresh's
  //     interceptors, which copy the `require` they get, so here the module's FACTORY is wrapped
  //     (`"factory"`): it is called last with the final `require`, and wraps that.
  // Which text a module version was compiled from: an `eval` devtool (Next, `eval-*` source maps)
  // puts the module's map in the factory's own text (../bundled.ts). Any other devtool (CRA's
  // `cheap-module-source-map`) puts every module's text in the map of the script the factory came
  // in: the bundle the runtime is in, a chunk, or a hot update. The proxy's statements tell which
  // (`scripts` below, called from the runtime's chunk and hot-update callbacks with
  // `document.currentScript` set to the script that brought the modules).
  const scriptOf = (): string | undefined => {
    try {
      const current = w.document && w.document.currentScript;
      return current && typeof current.src === "string" && current.src ? current.src : undefined;
    } catch {
      return undefined;
    }
  };
  const factoryScripts = new WeakMap<object, string>();
  const noteFactories = (modules: unknown, url: string | undefined): void => {
    try {
      if (!url || !modules || typeof modules !== "object") return;
      for (const id in modules) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const factory = (modules as any)[id];
        if (typeof factory === "function" && !factoryScripts.has(factory)) factoryScripts.set(factory, url);
      }
    } catch {
      // modules of another shape: their script is not known, and a factory without its own map gets no stamp
    }
  };
  /** The module version `factory` (the one in the module table) is, for module `id`. */
  const moduleFor = (id: unknown, factory: unknown): CapturedModule => {
    const chunk = factory && typeof factory === "function" ? factoryScripts.get(factory) : undefined;
    return { url: String(id), factory: factory || null, ...(chunk ? { chunk } : {}) };
  };
  /** `require` as `module` sees it: the same function, except that the JSX runtime is answered with `module`'s view. */
  const requireFor = (inner: (...a: unknown[]) => unknown, module: CapturedModule): unknown => {
    const key = {};
    const own = function (this: unknown, request: unknown) {
      // eslint-disable-next-line prefer-rest-params
      const out = inner.apply(this, arguments as unknown as unknown[]);
      return isRuntimeId(request) ? viewOf(out, module, key) : out;
    };
    // `__webpack_require__.d`, `.r`, `.n` ... are read off the function the module is given.
    Object.setPrototypeOf(own, inner);
    return own;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hookRequire = (req: any, script: string | undefined, mode: "require" | "factory"): boolean => {
    try {
      if (!req || typeof req !== "function" || !Array.isArray(req.i) || req.i.__inspa) return false;
      Object.defineProperty(req.i, "__inspa", { value: true });
      // The modules of the script the runtime is in are all in its table already.
      noteFactories(req.m, script);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      req.i.push((options: any) => {
        try {
          const id = options.id;
          const factory = options.factory;
          if (typeof factory !== "function") return;
          if (isRuntimeId(id)) {
            options.factory = function (this: unknown, module: { exports?: unknown }) {
              // eslint-disable-next-line prefer-rest-params
              const out = factory.apply(this, arguments);
              api.wrap(module && module.exports, "webpack");
              return out;
            };
            return;
          }
          if (!inProject(id)) return;
          // The factory this execution runs: the one in the module table, before anyone's interceptor wrapped it.
          const module = moduleFor(id, req.m && typeof req.m[id] === "function" ? req.m[id] : null);
          if (mode === "require") {
            if (typeof options.require === "function") options.require = requireFor(options.require, module);
            return;
          }
          options.factory = function (this: unknown) {
            // eslint-disable-next-line prefer-rest-params
            const args = Array.prototype.slice.call(arguments);
            if (typeof args[2] === "function") args[2] = requireFor(args[2], module);
            return factory.apply(this, args);
          };
        } catch {
          // this module's calls have no module: its elements get no stamp
        }
      });
      return true;
    } catch {
      // no interceptors: nothing is known about webpack's modules
      return false;
    }
  };
  try {
    const chunks = (w.webpackChunk_N_E = w.webpackChunk_N_E || []);
    chunks.push([
      ["__inspa__"],
      {},
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (req: any) => void hookRequire(req, undefined, "require"),
    ]);
  } catch {
    // a chunk array that cannot take the entry
  }
  /** What the proxy's statement in a webpack runtime gets back: null when nothing was hooked. */
  const webpackHook = (req: unknown, script: unknown): { scripts(modules: unknown): void } | null => {
    try {
      const url = typeof script === "string" && script ? script : undefined;
      if (!hookRequire(req, url, "factory")) return null;
      return {
        scripts(modules: unknown) {
          noteFactories(modules, scriptOf());
        },
      };
    } catch {
      return null;
    }
  };
  try {
    // A slot of the capture's own (a global the app does not know of), under a symbol, not enumerable.
    Object.defineProperty(api, Symbol.for("inspa.webpack"), { value: webpackHook, enumerable: false });
  } catch {
    // only Next's chunk array reaches webpack
  }

  // Turbopack: chunks register through `globalThis.TURBOPACK.push([script, id, factory, id, factory ...])`
  // (Next 15.5 and 16) or `push([script, { id: factory }])` (earlier). Each module runs with a context
  // whose prototype is shared (`Context.prototype`), and `context.i` / `context.r` are how a module
  // imports: those two are wrapped once, on the first context seen, so that modules a hot update
  // brings in later are seen too. What text each module version was compiled from: the map of the
  // chunk it came in, or the map that came with the hot update that replaced it.
  const turboText = new Map<unknown, { chunk?: string; map?: string | null }>();
  const turboModules = new WeakMap<object, CapturedModule>();
  let turboPatched = false;
  const turboModuleOf = (ctx: object): CapturedModule => {
    let module = turboModules.get(ctx);
    if (!module) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const id = (ctx as any).m ? (ctx as any).m.id : undefined;
      const text = turboText.get(id);
      module = {
        url: id === undefined ? null : String(id),
        ...(text && text.chunk ? { chunk: text.chunk } : {}),
        ...(text && "map" in text ? { map: text.map } : {}),
      };
      turboModules.set(ctx, module);
    }
    return module;
  };
  const patchContext = (ctx: unknown): void => {
    if (turboPatched || !ctx || typeof ctx !== "object") return;
    turboPatched = true;
    try {
      const proto = Object.getPrototypeOf(ctx);
      for (const name of ["i", "r"]) {
        const importer = proto && proto[name];
        if (typeof importer !== "function") continue;
        proto[name] = function (this: unknown, id: unknown) {
          // eslint-disable-next-line prefer-rest-params
          const out = importer.apply(this, arguments);
          if (!isRuntimeId(id) || !this || typeof this !== "object") return out;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const self = (this as any).m ? (this as any).m.id : undefined;
          return inProject(self) ? viewOf(out, turboModuleOf(this), this) : out;
        };
      }
    } catch {
      // a context of another shape: Turbopack's calls have no module
    }
  };
  const wrapTurboFactory = (id: unknown, factory: (...args: unknown[]) => unknown) =>
    function (this: unknown, ctx: unknown) {
      patchContext(ctx);
      // eslint-disable-next-line prefer-rest-params
      const out = factory.apply(this, arguments as unknown as unknown[]);
      if (isRuntimeId(id)) {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const m = ctx && ((ctx as any).m || (ctx as any).module);
          if (m) api.wrap(m.exports, "turbopack");
        } catch {
          // the runtime is not wrapped: nothing is captured
        }
      }
      return out;
    };
  const chunkUrlOf = (script: unknown): string | undefined => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (script && typeof (script as any).src === "string" && (script as any).src) return (script as any).src;
      if (typeof script === "string" && script) return new URL(`/_next/${script.replace(/^\/+/, "")}`, w.location.href).href;
      const current = w.document && w.document.currentScript;
      return current && typeof current.src === "string" && current.src ? current.src : undefined;
    } catch {
      return undefined;
    }
  };
  const noteTurboModule = (id: unknown, chunk: string | undefined): void => {
    // The runtime keeps the first factory registered for an id; so does this.
    if (!turboText.has(id)) turboText.set(id, chunk ? { chunk } : {});
  };
  const patchTurboChunk = (chunk: unknown): void => {
    try {
      if (!Array.isArray(chunk)) return;
      const url = chunkUrlOf(chunk[0]);
      let ids: unknown[] = [];
      for (let i = 1; i < chunk.length; i++) {
        const item = chunk[i];
        if (typeof item === "function") {
          for (const id of ids) noteTurboModule(id, url);
          chunk[i] = wrapTurboFactory(ids.find(isRuntimeId) ?? ids[0], item);
          ids = [];
        } else if (typeof item === "string" || typeof item === "number") {
          ids.push(item);
        } else if (item && typeof item === "object" && !Array.isArray(item)) {
          for (const id of Object.keys(item)) {
            if (typeof item[id] !== "function") continue;
            noteTurboModule(id, url);
            item[id] = wrapTurboFactory(id, item[id]);
          }
        }
      }
    } catch {
      // a chunk of another shape: its modules are not seen
    }
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wrapPushList = (list: any, patch: (entry: unknown) => unknown): any => {
    if (!list || typeof list !== "object" || list.__inspa) return list;
    try {
      if (Array.isArray(list)) for (let i = 0; i < list.length; i++) list[i] = patch(list[i]);
      const push = list.push;
      if (typeof push === "function") {
        list.push = function (this: unknown, ...entries: unknown[]) {
          return push.apply(this, entries.map(patch));
        };
      }
      Object.defineProperty(list, "__inspa", { value: true });
    } catch {
      // a list that cannot be wrapped
    }
    return list;
  };
  const globalList = (name: string, patch: (entry: unknown) => unknown): void => {
    try {
      let list = wrapPushList(w[name], patch);
      Object.defineProperty(w, name, {
        configurable: true,
        enumerable: true,
        get: () => list,
        set: (value: unknown) => {
          list = wrapPushList(value, patch);
        },
      });
    } catch {
      // a global that cannot be replaced
    }
  };
  globalList("TURBOPACK", (chunk) => {
    patchTurboChunk(chunk);
    return chunk;
  });
  // Hot updates: each chunk list's callback gets the update before Turbopack evaluates its modules.
  // What each replaced module came with is noted first, so the version that then runs is known.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const noteUpdate = (update: any): void => {
    try {
      const instruction = update && update.type === "partial" ? update.instruction : null;
      const merged = instruction && Array.isArray(instruction.merged) ? instruction.merged : [];
      for (const part of merged) {
        const entries = part && typeof part.entries === "object" && part.entries ? part.entries : {};
        for (const id of Object.keys(entries)) {
          const entry = entries[id];
          turboText.set(id, { map: entry && typeof entry.map === "string" ? entry.map : null });
        }
      }
    } catch {
      // an update of another shape: what it brings has no known text, and gets no stamp
    }
  };
  globalList("TURBOPACK_CHUNK_UPDATE_LISTENERS", (entry) => {
    if (!Array.isArray(entry) || typeof entry[1] !== "function") return entry;
    const callback = entry[1];
    return [
      entry[0],
      function (this: unknown, update: unknown) {
        noteUpdate(update);
        // eslint-disable-next-line prefer-rest-params
        return callback.apply(this, arguments);
      },
      ...entry.slice(2),
    ];
  });

  try {
    Object.defineProperty(w, "__INSPA_R19__", { value: api, configurable: true, writable: true, enumerable: false });
  } catch {
    // a window that cannot take the global: wrap() is never reached, nothing is captured
  }
  return api;
}
