// The page script the spike injects before any app script (the runner uses Playwright's
// addInitScript; the proxy of #1423 would put it first in <head> as a classic script).
// It holds both mechanisms:
//   J: wrap `jsxDEV` and keep its 5th argument ({ fileName, lineNumber, columnNumber });
//   S: read `fiber._debugStack`, take the frame of the JSX call, map it through the source map.
//   E: wrap `jsxDEV` as in J, but keep the element it returns and read the element's own
//      `_debugStack`: the stack of the latest render, where a fiber keeps the one it was created with.
// `window.__probeMode` ("jsx" | "element-stack" | "stack" | "stack-nocap" | "none") picks what is
// installed, so costs are measured apart. "stack-nocap" and "element-stack" also switch off
// React's cap of 10,000 owner stacks.
(() => {
  const mode = window.__probeMode || "none";
  const P = (window.__probe = {
    mode,
    sources: new WeakMap(), // element.props -> source argument
    elements: new WeakMap(), // element.props -> element (mode "element-stack")
    calls: 0,
    captured: 0,
    wrappedVia: [],
    recorded: {}, // script url -> { text, mapUrl, map } when window.__probeRecord is set
    mapFetches: 0,
    mapBytes: 0,
    mapMs: 0,
  });

  // ---------- J: capture the source argument ----------
  P.wrapRuntime = (rt, via) => {
    if (!rt || typeof rt.jsxDEV !== "function" || rt.jsxDEV.__inspa) return rt;
    const orig = rt.jsxDEV;
    const keepElement = mode === "element-stack";
    const wrapped = function __inspaJsxDEV(type, config, key, isStatic, source) {
      const el = orig.apply(this, arguments);
      P.calls++;
      if (el !== null && typeof el === "object" && el.props) {
        if (keepElement) P.elements.set(el.props, el);
        else if (source) P.sources.set(el.props, source);
        if (source) P.captured++;
      }
      return el;
    };
    wrapped.__inspa = true;
    try {
      rt.jsxDEV = wrapped;
      P.wrappedVia.push(via);
    } catch (err) {
      P.wrapError = String(err);
    }
    return rt;
  };

  const isJsxRuntimeId = (id) => /react[\\/]jsx-dev-runtime(\.js)?\b/.test(String(id)) || /react-jsx-dev-runtime\.development/.test(String(id));

  if (mode === "jsx" || mode === "element-stack") {
    // webpack (Next names its chunk array webpackChunk_N_E): an entry pushed before the webpack
    // runtime loads is replayed by it, and its third item is called with __webpack_require__
    // before any module runs. `__webpack_require__.i` (dev only) sees every module execution.
    const hookWebpack = (name) => {
      const arr = (self[name] = self[name] || []);
      arr.push([
        ["__inspa_probe__"],
        {},
        (req) => {
          P.webpackRequire = req;
          if (!Array.isArray(req.i)) return;
          req.i.push((options) => {
            if (!isJsxRuntimeId(options.id)) return;
            const factory = options.factory;
            options.factory = function (module) {
              const out = factory.apply(this, arguments);
              P.wrapRuntime(module.exports, "webpack:" + options.id);
              return out;
            };
          });
        },
      ]);
    };
    hookWebpack("webpackChunk_N_E");

    // Turbopack: chunks register through globalThis.TURBOPACK.push([script, id, factory, ...])
    // (Next 16) or push([script, { id: factory }]) (Next 15). Wrap the factory of the runtime module.
    const wrapTurboFactory = (id, factory) =>
      function (ctx) {
        const out = factory.apply(this, arguments);
        try {
          const m = ctx && (ctx.m || ctx.module);
          if (m && m.exports) P.wrapRuntime(m.exports, "turbopack:" + id);
          else P.turboNoModule = Object.keys(ctx || {}).join(",");
        } catch (err) {
          P.wrapError = String(err);
        }
        return out;
      };
    const patchTurboChunk = (chunk) => {
      if (!Array.isArray(chunk)) return;
      for (let i = 1; i < chunk.length; i++) {
        const item = chunk[i];
        if (typeof item === "function") {
          // ids come before their factory; several ids may share one factory
          let j = i - 1;
          while (j >= 1 && typeof chunk[j] !== "function") {
            if (isJsxRuntimeId(chunk[j])) {
              chunk[i] = wrapTurboFactory(chunk[j], item);
              break;
            }
            j--;
          }
        } else if (item && typeof item === "object") {
          for (const id of Object.keys(item)) {
            if (isJsxRuntimeId(id) && typeof item[id] === "function") item[id] = wrapTurboFactory(id, item[id]);
          }
        }
      }
    };
    const wrapTurboList = (list) => {
      if (!list || list.__inspa) return list;
      if (Array.isArray(list)) list.forEach(patchTurboChunk);
      const push = list.push;
      list.push = function (...chunks) {
        chunks.forEach(patchTurboChunk);
        return push.apply(this, chunks);
      };
      Object.defineProperty(list, "__inspa", { value: true });
      return list;
    };
    let turbo = wrapTurboList(globalThis.TURBOPACK || []);
    try {
      Object.defineProperty(globalThis, "TURBOPACK", {
        configurable: true,
        get: () => turbo,
        set: (v) => {
          turbo = wrapTurboList(v);
        },
      });
    } catch (err) {
      P.turboError = String(err);
    }
  }

  // ---------- S without the cap ----------
  // React counts jsxDEV calls in ReactSharedInternals.recentlyCreatedOwnerStacks and stops taking
  // real stacks at 10,000 until a render starts a second later. Every renderer hands that object
  // to the DevTools hook as `currentDispatcherRef`, so a hook installed before React can pin the
  // counter at 0. No module is rewritten.
  if (mode === "stack-nocap" || mode === "element-stack") {
    const pin = (internals) => {
      const shared = internals && internals.currentDispatcherRef;
      if (!shared || !("recentlyCreatedOwnerStacks" in shared)) return;
      try {
        Object.defineProperty(shared, "recentlyCreatedOwnerStacks", { configurable: true, get: () => 0, set: () => {} });
        P.capLifted = true;
      } catch (err) {
        P.capNote = String(err);
      }
    };
    let hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    if (!hook) {
      let n = 0;
      hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        renderers: new Map(),
        supportsFiber: true,
        inject(internals) {
          this.renderers.set(++n, internals);
          return n;
        },
        onCommitFiberRoot() {},
        onCommitFiberUnmount() {},
        onPostCommitFiberRoot() {},
        onScheduleFiberRoot() {},
        checkDCE() {},
      };
    }
    const inject = hook.inject;
    hook.inject = function (internals) {
      if (internals && internals.version && internals.findFiberByHostInstance) P.rendererVersion = internals.version;
      else if (internals && internals.version && !P.rendererVersion) P.rendererVersion = internals.version;
      pin(internals);
      return inject.apply(this, arguments);
    };
  }

  // ---------- fibers ----------
  // `__reactFiber$…` on a DOM node is set once and may be either of the fiber's two copies.
  // `__reactProps$…` is rewritten at every commit, so the copy whose memoizedProps is that
  // object is the committed one.
  let fiberKey = "";
  let propsKey = "";
  const fiberOf = (el) => {
    if (!fiberKey || !(fiberKey in el)) {
      // own keys only: for-in over a DOM element also walks its prototypes' few hundred properties
      for (const k of Object.keys(el)) {
        if (k.startsWith("__reactFiber$")) fiberKey = k;
        else if (k.startsWith("__reactProps$")) propsKey = k;
      }
    }
    const fiber = el[fiberKey] || null;
    const props = el[propsKey];
    if (fiber && props && fiber.memoizedProps !== props && fiber.alternate && fiber.alternate.memoizedProps === props) return fiber.alternate;
    return fiber;
  };
  const COMPOSITE = new Set([0, 1, 11, 14, 15]); // function, class, forwardRef, memo, simple memo
  const hasChild = (parent, child) => {
    for (let c = parent.child; c; c = c.sibling) if (c === child) return true;
    return false;
  };
  // The committed parent: `return` can point at the parent's other copy.
  const parentOf = (f) => {
    const p = f.return;
    if (!p) return null;
    return hasChild(p, f) || !p.alternate || !hasChild(p.alternate, f) ? p : p.alternate;
  };
  const usageFiberOf = (el) => {
    let f = fiberOf(el);
    f = f && parentOf(f);
    while (f && !COMPOSITE.has(f.tag)) f = parentOf(f);
    return f;
  };
  P.fiberFor = (el, kind) => (kind === "usage" ? usageFiberOf(el) : fiberOf(el));

  P.jsxSource = (fiber) => {
    if (!fiber) return null;
    const s = P.sources.get(fiber.memoizedProps) || P.sources.get(fiber.pendingProps);
    return s ? { file: s.fileName, line: s.lineNumber, column: s.columnNumber } : null;
  };

  // ---------- S: _debugStack ----------
  // One V8 stack line: "    at name (url:line:col)" or "    at url:line:col". The URL may hold
  // parentheses itself (webpack-internal:///(app-pages-browser)/./src/A.jsx).
  const parseLine = (text) => {
    let t = (text || "").trim();
    if (!t.startsWith("at ")) return null;
    t = t.slice(3);
    let fn = "";
    const open = t.indexOf(" (");
    if (open >= 0 && t.endsWith(")")) {
      fn = t.slice(0, open);
      t = t.slice(open + 2, -1);
    }
    const m = /^(.*):(\d+):(\d+)$/.exec(t);
    return m ? { fn, url: m[1], line: +m[2], column: +m[3] } : null;
  };
  // The stack is "Error: react-stack-top-frame", then jsxDEV itself (and this probe's wrapper
  // when it is installed), then the code that wrote the JSX.
  const REACT_FRAME = /(^|[ .])(jsxDEV|jsxs?|createElement|__inspaJsxDEV)( \[as [^\]]+\])?$/;
  P.stackFrame = (holder) => {
    const err = holder && holder._debugStack;
    if (!err) return { missing: true };
    const lines = (typeof err.stack === "string" ? err.stack : "").split("\n");
    if (/UnknownOwner/.test(lines[1] || "")) return { placeholder: true };
    let i = 1;
    let first = parseLine(lines[i]);
    if (first && first.fn === "fakeJSXCallSite") return { server: true, frame: (lines[2] || "").trim() };
    while (first && REACT_FRAME.test(first.fn)) first = parseLine(lines[++i]);
    if (!first || i === 1) return { unparsed: lines.slice(0, 4).join(" | ") };
    return first;
  };
  // The element of the latest render when the wrapper kept it, else the fiber.
  P.stackHolder = (fiber) => {
    if (!fiber) return null;
    return (mode === "element-stack" && (P.elements.get(fiber.memoizedProps) || P.elements.get(fiber.pendingProps))) || fiber;
  };

  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const B64V = new Int8Array(128).fill(-1);
  for (let i = 0; i < 64; i++) B64V[B64.charCodeAt(i)] = i;

  // Decodes one source map (v3) into lines of [genCol, source, line, col] segments.
  const decodeMap = (map, lineOffset, colOffset, out, scriptUrl) => {
    const base = map.sourceRoot ? map.sourceRoot.replace(/\/?$/, "/") : "";
    // sources are relative to the map, which sits next to (or inside) the script
    const sources = (map.sources || []).map((s) => {
      try {
        return scriptUrl ? new URL(base + s, scriptUrl).href : base + s;
      } catch {
        return base + s;
      }
    });
    const str = map.mappings || "";
    let line = lineOffset;
    let genCol = 0;
    let src = 0;
    let srcLine = 0;
    let srcCol = 0;
    let i = 0;
    const n = str.length;
    const field = [0, 0, 0, 0, 0];
    while (i < n) {
      const c = str.charCodeAt(i);
      if (c === 59) {
        line++;
        genCol = 0;
        i++;
        continue;
      }
      if (c === 44) {
        i++;
        continue;
      }
      let k = 0;
      while (i < n) {
        const ch = str.charCodeAt(i);
        if (ch === 44 || ch === 59) break;
        let value = 0;
        let shift = 0;
        let digit;
        do {
          digit = B64V[str.charCodeAt(i++)];
          value |= (digit & 31) << shift;
          shift += 5;
        } while (digit & 32);
        field[k++] = value & 1 ? -(value >>> 1) : value >>> 1;
      }
      genCol += field[0];
      if (k >= 4) {
        src += field[1];
        srcLine += field[2];
        srcCol += field[3];
        const at = line === lineOffset ? genCol + colOffset : genCol;
        (out[line] || (out[line] = [])).push([at, sources[src], srcLine, srcCol]);
      }
    }
  };

  const mapUrlOf = (text) => {
    const tail = text.length > 400000 ? text.slice(-400000) : text;
    const re = /\/\/[#@] sourceMappingURL=(\S+)/g;
    let m;
    let last = null;
    while ((m = re.exec(tail))) last = m[1];
    if (last) return last;
    // inline maps can be longer than the tail
    const i = text.lastIndexOf("//# sourceMappingURL=");
    return i < 0 ? null : text.slice(i + 21).split(/\s/)[0];
  };

  const maps = new Map(); // script url -> Promise<lines | null>
  P.loadMap = (url) => {
    let p = maps.get(url);
    if (!p) {
      p = (async () => {
        const t0 = performance.now();
        try {
          const text = await (await fetch(url)).text();
          P.mapFetches++;
          P.mapBytes += text.length;
          const ref = mapUrlOf(text);
          if (!ref) return null;
          const mapUrl = new URL(ref, url).href;
          const res = await fetch(mapUrl);
          const raw = await res.text();
          if (!mapUrl.startsWith("data:")) {
            P.mapFetches++;
            P.mapBytes += raw.length;
          }
          const map = JSON.parse(raw);
          if (window.__probeRecord) P.recorded[url] = { text, mapUrl: mapUrl.startsWith("data:") ? "(inline data: URL in text)" : mapUrl, map: mapUrl.startsWith("data:") ? null : map };
          const lines = [];
          if (Array.isArray(map.sections)) {
            for (const s of map.sections) if (s.map) decodeMap(s.map, s.offset.line, s.offset.column, lines, mapUrl.startsWith("data:") ? url : mapUrl);
            P.sectioned = true;
          } else decodeMap(map, 0, 0, lines, mapUrl.startsWith("data:") ? url : mapUrl);
          return lines;
        } catch (err) {
          P.mapError = String(err);
          return null;
        } finally {
          P.mapMs += performance.now() - t0;
        }
      })();
      maps.set(url, p);
    }
    return p;
  };

  const lookup = (lines, line, column) => {
    const segs = lines[line - 1];
    if (!segs) return null;
    let lo = 0;
    let hi = segs.length - 1;
    let hit = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid][0] <= column - 1) {
        hit = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (hit < 0) return null;
    const s = segs[hit];
    return { file: s[1], line: s[2] + 1, column: s[3] + 1 };
  };

  // webpack's eval-source-map frames are webpack-internal:// URLs. The module's map is inside
  // its factory's text (a data: URL in the eval'd string), reachable through __webpack_require__.m.
  // A hot update replaces the factory under the same id, so the cache entry is per factory.
  const webpackMaps = new Map(); // url -> { factory, promise }
  const webpackMap = (url) => {
    const req = P.webpackRequire || (P.webpackRequire = grabWebpackRequire());
    const id = url.replace(/^webpack-internal:\/\/\//, "");
    const factory = req && req.m && req.m[id];
    const hit = webpackMaps.get(url);
    let p = hit && hit.factory === factory ? hit.promise : null;
    if (!p) {
      p = (async () => {
        const t0 = performance.now();
        try {
          if (!factory) return null;
          const text = Function.prototype.toString.call(factory);
          const m = /sourceMappingURL=(data:application\/json[^"'\\\s]+)/.exec(text);
          if (!m) return null;
          P.mapBytes += m[1].length;
          const map = await (await fetch(m[1])).json();
          if (window.__probeRecord) P.recorded[url] = { text, mapUrl: "(inline data: URL in the module factory's text)", map: null };
          const lines = [];
          decodeMap(map, 0, 0, lines);
          return lines;
        } catch (err) {
          P.mapError = String(err);
          return null;
        } finally {
          P.mapMs += performance.now() - t0;
        }
      })();
      webpackMaps.set(url, { factory, promise: p });
    }
    return p;
  };
  const grabWebpackRequire = () => {
    let req = null;
    const arr = self.webpackChunk_N_E;
    if (arr && typeof arr.push === "function") arr.push([["__inspa_probe_late__"], {}, (r) => (req = r)]);
    return req;
  };

  const frameCache = new Map(); // "url:line:col" -> resolved location
  P.stackSource = async (fiber) => {
    const f = P.stackFrame(P.stackHolder(fiber));
    if (!f.url) return f;
    const internal = f.url.startsWith("webpack-internal:");
    const key = f.url + ":" + f.line + ":" + f.column;
    if (!internal && frameCache.has(key)) return frameCache.get(key);
    const lines = internal ? await webpackMap(f.url) : await P.loadMap(f.url);
    const loc = lines ? lookup(lines, f.line, f.column) : null;
    const out = loc ? { ...loc, frame: key } : { nomap: true, frame: key };
    frameCache.set(key, out);
    return out;
  };

  P.rawStack = (selector, kind) => {
    const el = document.querySelector(selector);
    const fiber = el && P.fiberFor(el, kind);
    const err = fiber && fiber._debugStack;
    return err && typeof err.stack === "string" ? err.stack : null;
  };
  P.clearCaches = () => {
    maps.clear();
    webpackMaps.clear();
    frameCache.clear();
  };

  // ---------- what the runner calls ----------
  P.locate = async (selector, kind) => {
    const el = document.querySelector(selector);
    if (!el) return { error: "no element" };
    const fiber = P.fiberFor(el, kind);
    if (!fiber) return { error: "no fiber" };
    return mode === "jsx" ? P.jsxSource(fiber) || { error: "no source" } : await P.stackSource(fiber);
  };

  // Locates every element matching the selector; returns timing and how many resolved.
  P.locateAll = async (selector) => {
    const els = document.querySelectorAll(selector);
    const t0 = performance.now();
    let ok = 0;
    let placeholder = 0;
    let firstMs = -1;
    for (const el of els) {
      const fiber = fiberOf(el);
      const r = mode === "jsx" ? P.jsxSource(fiber) : await P.stackSource(fiber);
      if (r && r.line) ok++;
      else if (r && r.placeholder) placeholder++;
      if (firstMs < 0) firstMs = performance.now() - t0;
    }
    return { count: els.length, ok, placeholder, ms: performance.now() - t0, firstMs, frames: frameCache.size };
  };

  // Stack parsing alone (no cache), to price the string work per element.
  P.parseAll = (selector) => {
    const els = document.querySelectorAll(selector);
    const t0 = performance.now();
    let n = 0;
    for (const el of els) if (P.stackFrame(P.stackHolder(fiberOf(el))).url) n++;
    return { count: els.length, parsed: n, ms: performance.now() - t0 };
  };
})();
