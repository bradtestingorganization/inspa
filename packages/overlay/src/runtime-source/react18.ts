/**
 * The React 18 source reader (#1419).
 *
 * A React 18 development build keeps, on every fiber made from a JSX element compiled by the dev
 * transform (`jsxDEV`, or `createElement` with `__source`):
 *   `_debugSource` = { fileName, lineNumber, columnNumber }   where the element is written
 *   `_debugOwner`  = the fiber of the component whose render created the element
 * That is what the build plugin stamps (`stampJsx`): `data-inspa-src` is the host element's own
 * `_debugSource`; `data-inspa-component` is its owner's name; and `data-inspa-usage`, the call
 * site of a component instance, is the owner's `_debugSource`.
 *
 * Usage differs from the build plugin in one way. The plugin passes `data-inspa-usage` as a
 * prop, so it only reaches the DOM when the component spreads its props onto an element. At run
 * time a spread can't be seen, so every root element of a component instance gets the usage (the
 * rule `instanceUsage` in ../insert.ts already applies): an element with its owner directly above
 * it, no other element or component in between.
 *
 * ## Which copy of a fiber (#1422)
 * A fiber has two copies, and only one is in the page. The DOM node's `__reactFiber$...` is set
 * once and can be either; `_debugOwner` likewise. React writes a new `_debugSource` on the copy it
 * is rendering, so the other copy can hold the source of an earlier render: a different JSX
 * element in the same slot, or the same one before a hot update moved it. The host fiber read is
 * the copy the stamper saw in the latest commit, and the owner is the copy found by walking up
 * from it (./fibers.ts). (The props on the DOM node do not tell the copies apart here: React 18
 * only rewrites `__reactProps$...` when an attribute changed.)
 *
 * ## A location is only given while it is true of the file as it is now (#1422)
 * The numbers in `_debugSource` were compiled into a version of the module, and a hot update does
 * not replace everything that version made: an element kept in state or in a ref, and a FUNCTION
 * kept in state or in a ref, which goes on making elements with the old numbers after the update.
 * So an element is not dated by when it appeared, but by the code that made it:
 *   - the capture (./react19/capture.ts) knows, for the source object of each `jsxDEV` call (a fresh
 *     object per call), the exact URL of the module version whose code made the call;
 *   - that version's source map carries the text it was compiled from (`sourcesContent`), and its
 *     identity (./hash.ts) is compared with the file's on disk (./versions.ts), exactly as the
 *     React 19 reader does. Equal: the numbers are about the file as it is. Not equal: `read` says
 *     `"stale"`, or leaves the usage out and sets `usageStale`;
 *   - the place itself is checked too: when that text has no `<tag` at the line and column, the
 *     transform's numbers are not the source's (some toolchains shift them), and no location is given.
 * On webpack and Turbopack (Next, #1614) the capture hands each module version a `jsxDEV` of its own,
 * and the version's text is in what the bundler already gave the page (../bundled.ts): the factory's
 * inline map on webpack, the chunk's or the hot update's map on Turbopack.
 * When the code that made an element is not known (a bundler whose runtime the proxy does not
 * wrap, an element from `createElement` with `__source`), there is nothing to compare: the location
 * is given only for a file whose text has not changed since the page loaded, and withheld after.
 * On a page with no version service (not served by the local proxy) none of this is checked.
 *
 * Production builds, and React 19, have no `_debugSource`: the reader returns null.
 */
import { committedHost, componentName, createPageLookup, instanceRootOf, isObject, type FiberLike, type ReadHints } from "./fibers.js";
import { carriedMap, carriedMapReady, createServedTextLoader, isBundled, needsServedText, versionText, type ServedTextLoader } from "./bundled.js";
import { fileBaseName, outsideFile, relativeToRoot } from "./paths.js";
import { sourceMark, type SourceMark } from "./hash.js";
import type { Capture } from "./react19/capture.js";
import { loadMapFor, pageLoaded, type MapLoader } from "./react19/maps.js";
import type { DecodedSourceMap } from "./react19/sourcemap.js";
import type { DefinedIn, NoUsage, RuntimeSource, SourceLocation, SourceReader, StaleSource, UsageMemo, UsageSource } from "./types.js";
import { nearestUsage, usedBy } from "./usage.js";
import { sourceVersionsOf, type SourceVersions } from "./versions.js";

/** `fiber._debugSource` in React 18. Older JSX transforms leave `columnNumber` out. */
interface DebugSource {
  fileName?: unknown;
  lineNumber?: unknown;
  columnNumber?: unknown;
}

type Checked = (SourceLocation & { mark?: SourceMark }) | "pending" | "stale" | null;

function location(source: unknown, root: string): SourceLocation | null {
  if (!isObject(source) || typeof source.fileName !== "string") return null;
  const line = (source as DebugSource).lineNumber;
  if (typeof line !== "number" || !Number.isInteger(line) || line < 1) return null;
  const file = relativeToRoot(source.fileName, root);
  if (!file) return null;
  // Babel's and SWC's dev transforms count columns from 1, as stampJsx does. A transform that
  // records no column still has to give a `file:line:col` stamp: column 1, the start of the line.
  const col = (source as DebugSource).columnNumber;
  const column = typeof col === "number" && Number.isInteger(col) && col >= 1 ? col : 1;
  return { file, line, column };
}

interface Page {
  capture: Capture | null;
  versions: SourceVersions | null;
}

const lookupPage = createPageLookup<Capture>((capture) => typeof capture.moduleOfSource === "function");
function pageOf(node: unknown): Page {
  const { capture, win } = lookupPage(node);
  return { capture, versions: win ? sourceVersionsOf(win) : null };
}

const isHost18 = (fiber: unknown): fiber is FiberLike => isObject(fiber) && typeof fiber.type === "string";

export interface React18ReaderOptions {
  /** Where the source maps of module versions come from. Default: the page's `fetch`, one request per module URL. */
  maps?: MapLoader;
  /** Where the text of a webpack module version whose code carries no map comes from (#1614). Default: the proxy, after the page's `load`. */
  served?: ServedTextLoader;
}

export function createReact18Reader(options: React18ReaderOptions = {}): SourceReader & { read: typeof sourceOfFiber } {
  const loader = options.maps ?? { load: loadMapFor };
  const servedLoader = options.served ?? createServedTextLoader();
  /** Per module version (its factory) and file: the text the proxy gave, null when none, `"loading"` until then. */
  const served = new WeakMap<object, Map<string, DecodedSourceMap | null | "loading">>();
  /** Per module URL: the decoded map, null when it has none, `"loading"` until that is known. */
  const maps = new Map<string, DecodedSourceMap | null | "loading">();
  const listeners = new Set<() => void>();
  let waiting = false;
  /** Read again once the page has loaded (what waits for it: ../bundled.ts, `carriedMapReady`). */
  function afterLoad(): void {
    if (waiting) return;
    waiting = true;
    void pageLoaded().then(() => {
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          // one listener's trouble is not the others'
        }
      }
    });
  }

  function fetchMap(url: string): void {
    maps.set(url, "loading");
    const done = (map: DecodedSourceMap | null) => {
      maps.set(url, map);
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          // one listener's trouble is not the others'
        }
      }
    };
    loader.load(url).then(done, () => done(null));
  }

  function servedText(module: NonNullable<ReturnType<Capture["moduleOfSource"]>>, file: string): DecodedSourceMap | null | "loading" {
    const factory = module.factory as object;
    let files = served.get(factory);
    if (!files) served.set(factory, (files = new Map()));
    const known = files.get(file);
    if (known !== undefined) return known;
    files.set(file, "loading");
    const done = (map: DecodedSourceMap | null) => {
      files!.set(file, map);
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          // one listener's trouble is not the others'
        }
      }
    };
    servedLoader.load(module, file).then(done, () => done(null));
    return "loading";
  }

  /** The location `source` records, if the code that made its element was compiled from the file's text as it is now. */
  function check(source: unknown, root: string, page: Page): Checked {
    const where = location(source, root);
    if (!where) return null;
    const versions = page.versions;
    if (!versions?.available) return where;
    const now = versions.current(where.file);
    if (now === undefined) return "pending";
    if (now === null) return "stale"; // a file the proxy cannot read cannot be checked
    const module = page.capture?.moduleOfSource(source);
    if (isBundled(module)) {
      // webpack and Turbopack (#1614): the module version that made the element carries its text (../bundled.ts).
      if (!carriedMapReady(module!)) {
        afterLoad();
        return "pending";
      }
      let map = carriedMap(module!);
      if (map === null && needsServedText(module)) {
        // A devtool without `eval` (CRA): the text comes from the proxy (../bundled.ts).
        const got = servedText(module!, where.file);
        if (got === "loading") return "pending";
        map = got;
      } else if (map === undefined) {
        const loaded = maps.get(module!.chunk!);
        if (loaded === undefined) fetchMap(module!.chunk!);
        if (loaded === undefined || loaded === "loading") return "pending";
        map = loaded;
      }
      const text = map ? versionText(map, where.file, root, where.line, where.column) : null;
      if (!text || text.contentHash !== now || !text.mark) return "stale";
      return { ...where, mark: text.mark };
    }
    const url = module?.url;
    if (typeof url !== "string") {
      // The code that made it is not known: only a file that has not changed since the page loaded is safe.
      return versions.validSince(where.file) === 0 ? where : "stale";
    }
    const map = maps.get(url);
    if (map === undefined) fetchMap(url);
    if (map === undefined || map === "loading") return "pending";
    if (map === null) return "stale";
    for (let i = 0; i < map.sources.length; i++) {
      if (map.contentHashes[i] == null || relativeToRoot(map.sources[i]!, root) !== where.file) continue;
      if (map.contentHashes[i] !== now) return "stale";
      const mark = sourceMark(map.contents[i]!, where.line, where.column);
      return mark ? { ...where, mark } : "stale"; // numbers that do not point at a tag are not the source's
    }
    return "stale";
  }

  function readFiber(fiber: unknown, root: string, hints?: ReadHints): RuntimeSource | StaleSource | "pending" | null {
    if (!isHost18(fiber)) return null;
    const host = committedHost(fiber, hints, false);
    const page = pageOf(host.stateNode);
    const where = check(host._debugSource, root, page);
    if (where === null || typeof where === "string") return where;
    const first: FiberLike | null = isObject(host._debugOwner) ? (host._debugOwner as FiberLike) : null;
    const component = (first && componentName(first.type)) || fileBaseName(where.file);
    // The copy of the owner that is in the page: the other one can hold the `_debugSource` of an earlier render.
    const owner = first ? instanceRootOf(host, first, hints) : null;
    const usage = owner ? check(owner._debugSource, root, page) : null;
    const { mark, ...at } = where;
    const base = { ...at, component, ...(mark ? { mark } : {}) };
    if (usage === "stale") return { ...base, usage: null, usageStale: true };
    if (usage === null || usage === "pending") return { ...base, usage: null };
    const { mark: usageMark, ...usageAt } = usage;
    return { ...base, usage: usageAt, ...(usageMark ? { usageMark } : {}) };
  }

  /** #1611: the usage that rendered a host element whose own `_debugSource` is not a place in the project. */
  function usageOf(fiber: unknown, root: string, hints?: ReadHints, memo?: UsageMemo): UsageSource | NoUsage | "pending" | "stale" | null {
    // `_debugSource` is a field of every fiber of a React 18 development build, set or not.
    if (!isHost18(fiber) || !("_debugSource" in fiber)) return null;
    const host = committedHost(fiber, hints, false);
    const page = pageOf(host.stateNode);
    const own = host._debugSource;
    // An element that has a place of its own in the project, only not right now: it is never given a usage instead.
    const mine = check(own, root, page);
    if (mine !== null) return mine === "stale" ? "stale" : "pending";
    const defined: DefinedIn = (isObject(own) && typeof own.fileName === "string" && outsideFile(own.fileName, root)) || { from: "unknown" };
    const locate = (instance: FiberLike) => check(instance._debugSource, root, page);
    const found = nearestUsage(host, hints, locate, memo);
    if (found === null) return { defined };
    if (typeof found === "string") return found;
    const by = usedBy(found.instance, hints, locate);
    return { ...found, defined, ...(by ? { by } : {}) };
  }

  return {
    name: "react18",
    usage(fiber, root, hints, memo) {
      try {
        return usageOf(fiber, root, hints, memo);
      } catch {
        return null;
      }
    },
    read(fiber, root, hints) {
      try {
        const source = readFiber(fiber, root, hints);
        return source === "pending" ? null : source;
      } catch {
        return null;
      }
    },
    miss(fiber, root, hints) {
      try {
        const source = readFiber(fiber, root, hints);
        return source === "pending" || source === "stale" ? source : null;
      } catch {
        return null;
      }
    },
    onUpdate(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const react18Reader: SourceReader = createReact18Reader();

/**
 * The source of a host fiber (`fiber.type` is a tag name), as the build plugin would have stamped
 * its element. Null for anything else, for a fiber with no `_debugSource`, for a file outside
 * `root` or in `node_modules`, and while the file's version is being asked for; `"stale"` for an
 * element made by code of an older text of its file.
 */
export function sourceOfFiber(fiber: unknown, root: string, hints?: ReadHints): RuntimeSource | StaleSource | null {
  return react18Reader.read(fiber, root, hints);
}
