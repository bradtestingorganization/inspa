/**
 * The React 19 source reader (#1422, decided in the runtime-source-react19 decision record), for Vite.
 *
 * A React 19 development build has no `fiber._debugSource`. What this reader uses instead:
 *   1. the capture (./capture.ts, in the page before React): every `jsxDEV` call's element, kept
 *      under its `props` object;
 *   2. the DOM node's `__reactProps$...`: the props of the render React committed last. (The
 *      fiber on the node, `__reactFiber$...`, can be either of the fiber's two copies, and a fiber
 *      keeps the stack of the element it was first made from, which is stale after a hot update.)
 *   3. the captured element's `_debugStack` (React 19.1+): its frame of the JSX call (./stack.ts),
 *      mapped through the module's source map (./maps.ts, ./sourcemap.ts) to the `<` of the tag,
 *      which is what the build plugin stamps.
 *
 * `component` and `usage` follow the React 18 reader (../react18.ts): the component is the name of
 * `_debugOwner`, and an element that is a root of its owner's instance gets, as usage, the place
 * where the owner's own element was written (looked up the same way, from the owner's props).
 *
 * A source map is fetched once per module URL. `read` is synchronous: it returns null while the map
 * is on its way, and the `onUpdate` listeners are called when it is in.
 *
 * ## A location is only given while it is true of the file as it is now
 * A hot update loads a module again under a new URL. An element that was not made again (kept in
 * state or in a ref, or the `<Card />` of a `memo` component that skipped its render) still has
 * the stack of the old module, and its numbers are about the old text. The map of each module
 * version carries that text (`sourcesContent`), so its identity (../hash.ts) is compared with the
 * file's on disk (../versions.ts): equal, and the location is right whatever was replaced; not
 * equal, and `read` says `"stale"` for the element itself, or leaves the usage out and sets
 * `usageStale`. While the file's version is being asked for (after every hot update) there is no
 * answer at all. Nothing is re-mapped by guesswork: the element gets its location back when it is
 * made again, which a reload of the page always does.
 *
 * Nothing is guessed. No capture, no stack (React 19.0.x), React's placeholder stack, a Server
 * Component's stack, no source map, an unknown stack shape: no source, and `miss` says which.
 *
 * ## JavaScriptCore: Safari, and the desktop app's window (#1688)
 * Its stacks name no frame for React's `jsxDEV`, and a JSX call in tail position (the root JSX a
 * component returns, a row of a `.map()`) has no frame at all (./stack.ts). A build that did name
 * React's frame would still drop those frames, and its stacks would look like Firefox's, so every
 * stack in the `name@url` notation is treated alike, named or not (#1713; Firefox passes the proof).
 * On a stack of that notation nothing is taken on trust:
 * - the frame after the wrapper is used only when it is in the very module version that made the
 *   call (the wrapper knows it) AND the module's source map says a JSX tag is written where the
 *   frame maps to, of the element's own name when the tag is an intrinsic one (`<li`, never `<Row`);
 * - when there is no such frame (a tail call), the `jsxDEV` source argument is used, but only when
 *   that tag is written at the argument's line and column of the text the map carries, and only
 *   when the module version's own code vouches for it (./arguments.ts, #1704): parsed by the proxy,
 *   every use the code makes of the JSX runtime is a call that writes its argument out, and every
 *   call that writes this argument is mapped to exactly the place it names. That places a file of
 *   one-element components that repeat a tag, and refuses wherever a toolchain numbers arguments
 *   wrongly (the ADR: Vite 6 and 7) or the code can hand an element another element's argument
 *   (QA on PR #1773). Without the proxy's answer nothing is placed by its argument;
 * - anything else is `unread-stack`: no location, never the line of a neighbour or of a caller.
 *   Such an element is then placed like any element with no source of its own: by the usage of
 *   the component instance it belongs to (../usage.ts), or not at all.
 * Every answer for an element is settled once its map and its module's check are in: a list of
 * 3,000 refused rows costs one lookup each per stamper pass (#1713).
 *
 * Not captured at all: elements made by `createElement`, `cloneElement` or a prebuilt library. One case is still
 * placed: the child a slot was handed and drew with props added (`<Button asChild><Link/></Button>`), which is where
 * that child is written ({@link handedOver}).
 *
 * ## Next: the source argument (#1530)
 * On webpack and Turbopack the JSX transform's source argument is exact (the ADR's measurements),
 * so a call the capture got from one of their module versions is located by its argument, with no
 * stack and no source map for the numbers. The version's own text (../bundled.ts) is what the
 * location is checked against and what its mark is read from, exactly as a map's text is above.
 * A call with no argument is `no-argument`; one whose module version's text is not known is
 * `no-map`. An element a Server Component made was never a call on the client: `server`.
 *
 * ## Next App Router: a Server Component's element (#1372)
 * Its fiber's `_debugStack` is the one React replayed from the server (./stack.ts,
 * `serverFrameOfStack`): the frame names the server's module (`webpack-internal:///(rsc)/./app/page.tsx`)
 * and a position in the server's generated code of it. Next's dev server hands out that module's map
 * (`/__nextjs_source-map?filename=<url>`, what React's own `findSourceMapURL` asks it for), with the
 * file's text, so the frame is mapped and checked exactly as a Vite module's is. No map, a frame of
 * another shape, or a page that is not Next's App Router: `server`, as before.
 */
import { committedHost, componentName, createPageLookup, domProps, instanceRootOf, isObject, parentOf, type FiberLike, type ReadHints } from "../fibers.js";
import type { SourceMark } from "../hash.js";
import {
  carriedMap,
  carriedMapReady,
  createServedTextLoader,
  isBundled,
  needsServedText,
  versionText,
  type ServedTextLoader,
  type VersionText,
} from "../bundled.js";
import { noteOutside } from "../build-root.js";
import { fileBaseName, outsideFile, relativeToRoot } from "../paths.js";
import type { DefinedIn, MissReason, NoUsage, RuntimeSource, SourceLocation, SourceReader, StaleSource, UsageMemo, UsageSource } from "../types.js";
import { type InstanceLocation, nearestUsage, usedBy } from "../usage.js";
import { sourceVersionsOf, type SourceVersions } from "../versions.js";
import type { CapturedCall, CapturedModule, Capture } from "./capture.js";
import { checkUses, proxyUses, vouches, type ArgumentCheck, type UsesLoader } from "./arguments.js";
import { codeOf, createMapLoader, pageLoaded, type MapLoader } from "./maps.js";
import { originalPosition, type DecodedSourceMap, type OriginalPosition } from "./sourcemap.js";
import { frameOfStack, serverFrameOfStack, type StackFrame } from "./stack.js";

type Outcome = OriginalPosition | MissReason | "pending";
/** A position in a file of the project, checked against the file's current text. */
type Checked = (SourceLocation & { mark?: SourceMark }) | "pending" | "stale" | null;

export interface React19ReaderOptions {
  /** Where source maps come from. Default: the page's `fetch`, one request per module URL. */
  maps?: MapLoader;
  /** Where the text of a webpack module version whose code carries no map comes from (#1614). Default: the proxy, after the page's `load`. */
  served?: ServedTextLoader;
  /** What a module's code does with the JSX runtime (./arguments.ts). Default: the page's proxy. */
  uses?: UsesLoader;
  /** Default {@link SERVER_WAIT_MS}. */
  serverWaitMs?: number;
}

/** How long a Server Component's element whose file changed waits for the server to send it again before it is out of date. */
const SERVER_WAIT_MS = 30_000;

export function createReact19Reader(options: React19ReaderOptions = {}): SourceReader {
  const loader = options.maps ?? createMapLoader();
  const servedLoader = options.served ?? createServedTextLoader();
  /** Per module version (its factory) and file: the text the proxy gave, null when none, `"loading"` until then. */
  const served = new WeakMap<object, Map<string, DecodedSourceMap | null | "loading">>();
  function servedText(module: CapturedModule, file: string): DecodedSourceMap | null | "loading" {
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
  const usesLoader = options.uses ?? proxyUses();
  /** Per module version's map: the check of its calls, null when it is unproven, "loading" until known. */
  const checks = new WeakMap<DecodedSourceMap, ArgumentCheck | null | "loading">();
  function checkOf(map: DecodedSourceMap, url: string): ArgumentCheck | null | "pending" {
    const known = checks.get(map);
    if (known === "loading") return "pending";
    if (known !== undefined) return known;
    const code = codeOf(map);
    if (code === undefined) {
      checks.set(map, null);
      return null;
    }
    checks.set(map, "loading");
    const done = (check: ArgumentCheck | null) => {
      checks.set(map, check);
      notify();
    };
    usesLoader(code, url).then(
      (uses) => done(checkUses(uses, map)),
      () => done(null),
    );
    return "pending";
  }
  /** Per module URL: the decoded map, null when it has none, `"loading"` until that is known. */
  const maps = new Map<string, DecodedSourceMap | null | "loading">();
  /**
   * What a captured element resolved to, once that can no longer change for the root it was read against. A deployed
   * preview's root changes once (#851: the folder it was built in, ../build-root.ts), and its elements are read again.
   */
  const settledByRoot = new WeakMap<object, { root: string; outcome: OriginalPosition | MissReason }>();
  const settled = {
    get: (element: object, root: string) => {
      const known = settledByRoot.get(element);
      return known && known.root === root ? known.outcome : undefined;
    },
    set: (element: object, root: string, outcome: OriginalPosition | MissReason) => void settledByRoot.set(element, { root, outcome }),
  };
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

  /** Tell the stamper that elements `read` had no source for may have one now. */
  function notify(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // one listener's trouble is not the others'
      }
    }
  }

  function fetchMap(url: string): void {
    maps.set(url, "loading");
    const done = (map: DecodedSourceMap | null) => {
      maps.set(url, map);
      notify();
    };
    loader.load(url).then(done, () => done(null));
  }

  /** One answer per call site of a module version: a list of 3,000 rows is one lookup, not 3,000. */
  const positions = new WeakMap<DecodedSourceMap, Map<number, OriginalPosition | null>>();
  function positionIn(map: DecodedSourceMap, line: number, column: number): OriginalPosition | null {
    let known = positions.get(map);
    if (!known) positions.set(map, (known = new Map()));
    const key = line * 100_000 + column;
    let at = known.get(key);
    if (at === undefined) known.set(key, (at = column < 100_000 ? originalPosition(map, line, column) : null));
    return at;
  }

  /** Where the JSX of a captured element is, as the source map of its own module version names it. */
  function locate(call: CapturedCall, root: string): Outcome {
    const element = call.element;
    const known = settled.get(element, root);
    if (known) return known;
    let outcome: Outcome;
    const holder = (element as { _debugStack?: unknown })._debugStack;
    // No stack at all is React 19.0.x; a stack that cannot be read is another matter (#1688).
    const frame = isObject(holder) ? frameOfStack(holder.stack) : null;
    if (!isObject(holder)) outcome = "no-stack";
    else if (typeof frame === "string") outcome = frame;
    else if (frame === null || frame.unproven) return locateUnproven(call, frame, root);
    else {
      const map = maps.get(frame.url);
      if (map === undefined) fetchMap(frame.url);
      if (map === undefined || map === "loading") return "pending";
      outcome = (map && positionIn(map, frame.line, frame.column)) || "no-map";
    }
    settled.set(element, root, outcome);
    return outcome;
  }

  /**
   * Per module version, on stacks of JavaScriptCore's shape: at how many call sites the `jsxDEV` source
   * argument was the place a proven frame mapped to, and at how many it was not.
   */
  const argumentProof = new WeakMap<CapturedModule, { agree: Set<string>; disagree: number }>();

  /** One answer per map, file and place: the rows of a list share their call site (#1713). */
  const texts = new WeakMap<DecodedSourceMap, Map<string, VersionText | null>>();
  function textAt(map: DecodedSourceMap, file: string, root: string, line: number, column: number): VersionText | null {
    let known = texts.get(map);
    if (!known) texts.set(map, (known = new Map()));
    const key = `${line}:${column}:${file}`;
    let text = known.get(key);
    if (text === undefined) known.set(key, (text = versionText(map, file, root, line, column)));
    return text;
  }

  /** The source argument of a call as a place in a file of the project, or null when it is not one. */
  function argumentOf(call: CapturedCall, root: string): { fileName: string; file: string; line: number; column: number } | null {
    const source = call.source as { fileName?: unknown; lineNumber?: unknown; columnNumber?: unknown } | null | undefined;
    if (!isObject(source) || typeof source.fileName !== "string" || !source.fileName) return null;
    const line = source.lineNumber;
    const column = source.columnNumber;
    if (!Number.isInteger(line) || !Number.isInteger(column) || (line as number) < 1 || (column as number) < 1) return null;
    const file = relativeToRoot(source.fileName, root);
    return file ? { fileName: source.fileName, file, line: line as number, column: column as number } : null;
  }

  /**
   * True when the JSX tag written at a place can be the one that made an element of `type`. An
   * intrinsic tag (`<li`, `<svg:rect`) makes an element of exactly that type; any other tag is an
   * expression (`<Row`, `<motion.div`, `<Tag`), whose value the text does not tell.
   */
  function tagFits(tag: string, type: unknown): boolean {
    return isIntrinsic(tag) ? type === tag : true;
  }
  const isIntrinsic = (tag: string): boolean => /^[a-z]/.test(tag) && !tag.includes(".");

  /**
   * #1688: the place of a call whose stack is not understood (`frame` null) or is in the `name@url`
   * notation (`frame.unproven`: only "the frame after the wrapper", #1713). See the top of this file: the frame when
   * it is proven to be the call site, else the source argument when it is proven right in this
   * module version, else `unread-stack`.
   */
  function locateUnproven(call: CapturedCall, frame: StackFrame | null, root: string): Outcome {
    const element = call.element;
    const settle = (outcome: OriginalPosition | MissReason): Outcome => {
      settled.set(element, root, outcome);
      return outcome;
    };
    const module = call.module as CapturedModule | undefined;
    const url = module && typeof module.url === "string" ? module.url : null;
    // The wrapper could not tell which module called it: nothing to prove a frame or an argument against.
    if (!module || !url) return settle("unread-stack");
    const map = maps.get(url);
    if (map === undefined) fetchMap(url);
    if (map === undefined || map === "loading") return "pending";
    // Without the module's own map and its text, neither the frame nor the argument can be checked.
    if (!map) return settle("no-map");
    const type = (element as { type?: unknown }).type;
    const argument = argumentOf(call, root);
    if (frame && frame.url === url) {
      const at = positionIn(map, frame.line, frame.column);
      if (at && at.mark && tagFits(at.mark.tag, type)) {
        if (argument) {
          let proof = argumentProof.get(module);
          if (!proof) argumentProof.set(module, (proof = { agree: new Set(), disagree: 0 }));
          if (relativeToRoot(at.source, root) === argument.file && at.line === argument.line && at.column === argument.column)
            proof.agree.add(`${at.line}:${at.column}`);
          else proof.disagree++;
        }
        return settle(at);
      }
    }
    // No frame of the call site (a tail call). The argument, when the module version's code vouches for it.
    const proof = argumentProof.get(module);
    if (!argument || (proof && proof.disagree > 0)) return settle("unread-stack");
    // #1704 (QA on PR #1773, #1775): only when every use the module's code makes of the JSX runtime is a
    // call that writes its argument out, and every call that writes THIS argument is mapped to exactly
    // the place it names (./arguments.ts). Otherwise an element could carry another element's place.
    const check = checkOf(map, url);
    if (check === "pending") return "pending";
    if (!vouches(check, argument.line, argument.column)) return settle("unread-stack");
    const text = textAt(map, argument.file, root, argument.line, argument.column);
    if (!text || !text.mark || !tagFits(text.mark.tag, type)) return settle("unread-stack");
    return settle({ source: argument.fileName, line: argument.line, column: argument.column, contentHash: text.contentHash, mark: text.mark });
  }

  /** Where a call from a webpack or Turbopack module version was written: its source argument, checked against the version's text. */
  function locateByArgument(call: CapturedCall, root: string): Outcome {
    const element = call.element;
    const known = settled.get(element, root);
    if (known) return known;
    const outcome = argumentOutcome(call, root);
    if (outcome !== "pending") settled.set(element, root, outcome);
    return outcome;
  }

  function argumentOutcome(call: CapturedCall, root: string): Outcome {
    const source = call.source as { fileName?: unknown; lineNumber?: unknown; columnNumber?: unknown } | null | undefined;
    const line = isObject(source) ? source.lineNumber : undefined;
    const column = isObject(source) ? source.columnNumber : undefined;
    if (
      !isObject(source) ||
      typeof source.fileName !== "string" ||
      !source.fileName ||
      !Number.isInteger(line) ||
      !Number.isInteger(column) ||
      (line as number) < 1 ||
      (column as number) < 1
    ) {
      return "no-argument";
    }
    const position = { source: source.fileName, line: line as number, column: column as number };
    const module = call.module;
    // One answer per call site of a module version: a list of 3,000 rows is one lookup, not 3,000.
    let sites = isBundled(module) ? bySite.get(module) : undefined;
    if (isBundled(module) && !sites) bySite.set(module, (sites = new Map()));
    // The root is in the key: once a deployed preview's build folder is known (#851) the same site is in the project.
    const key = `${root}|${source.fileName}:${position.line}:${position.column}`;
    const known = sites?.get(key);
    if (known) return known;
    const file = relativeToRoot(source.fileName, root);
    // Outside the project or in node_modules: no stamp and no reason (`check` says null).
    let outcome: Outcome;
    if (!file) outcome = { ...position, contentHash: null, mark: null };
    else if (!isBundled(module)) outcome = "no-map";
    else outcome = siteOutcome(module, file, root, position);
    if (sites && outcome !== "pending") sites.set(key, outcome);
    return outcome;
  }

  const bySite = new WeakMap<CapturedModule, Map<string, OriginalPosition | MissReason>>();
  function siteOutcome(module: CapturedModule, file: string, root: string, position: { source: string; line: number; column: number }): Outcome {
    if (!carriedMapReady(module)) {
      afterLoad();
      return "pending";
    }
    let map = carriedMap(module);
    if (map === null && needsServedText(module)) {
      // A devtool without `eval` (CRA): the text comes from the proxy (../bundled.ts).
      const got = servedText(module, file);
      if (got === "loading") return "pending";
      map = got;
    } else if (map === undefined) {
      const url = module.chunk!;
      const loaded = maps.get(url);
      if (loaded === undefined) fetchMap(url);
      if (loaded === undefined || loaded === "loading") return "pending";
      map = loaded;
    }
    const text = map ? versionText(map, file, root, position.line, position.column) : null;
    // No text, or the text has no tag where the numbers point: they cannot be checked, so they are not given.
    if (!text || !text.mark) return "no-map";
    return { ...position, contentHash: text.contentHash, mark: text.mark };
  }

  /** A call's place: by its argument on webpack and Turbopack, by its element's stack elsewhere (Vite). */
  function locateCall(call: CapturedCall, capture: Capture, root: string): Outcome {
    if (isBundled(call.module) || capture.via === "webpack" || capture.via === "turbopack") return locateByArgument(call, root);
    return locate(call, root);
  }

  /** The server's description of one use of a Server Component (React's `ReactComponentInfo`). */
  type ServerInfo = Record<string, unknown>;
  function isServerInfo(owner: unknown): owner is ServerInfo {
    return isObject(owner) && typeof owner.tag !== "number" && (typeof owner.name === "string" || "env" in owner);
  }

  /** A host element a Server Component made: its owner is the server's description of a component, not a fiber, or its stack says so. */
  function isServerElement(fiber: FiberLike): boolean {
    const owner = fiber._debugOwner;
    if (isServerInfo(owner)) return true;
    const stack = (fiber as { _debugStack?: unknown })._debugStack;
    return isObject(stack) && frameOfStack(stack.stack) === "server";
  }

  const lookupPage = createPageLookup<Capture>((capture) => typeof capture.lookup === "function");
  function pageOf(node: unknown): { capture: Capture | null; versions: SourceVersions | null; win: Window | null } {
    const { capture, win } = lookupPage(node);
    return { capture, versions: win ? sourceVersionsOf(win) : null, win };
  }

  /** Per map URL of a Server Component's module (#1372): the decoded map, null when it has none, `"loading"` until known. */
  const serverMaps = new Map<string, DecodedSourceMap | null | "loading">();
  /** What each server element's stack resolved to, once that can no longer change for the root (as `settled`). */
  const serverSettled = new WeakMap<object, { root: string; outcome: OriginalPosition | "server" }>();
  /**
   * Per map URL: the stacks that were read while its map was last fetched again. A stack among them
   * that still maps through a map of another text never asks again (no loop while the page shows an
   * old render); a new one (the server sent the page again) does, once for its whole render.
   */
  const serverTried = new Map<string, WeakSet<object>>();

  /**
   * On Turbopack a map is a whole chunk's, and an edit to one file moves the lines of the others in it: a stack read
   * through another build's map is a place in some other file. So a stack is only read through a map of its own render
   * (`SourceVersions.renders`): the render that each stack was first seen in, and that each map was asked for in.
   */
  const stackRender = new WeakMap<object, number>();
  const mapRender = new Map<string, number>();

  function fetchServerMap(mapUrl: string, fetchUrl: string, render: number): void {
    serverMaps.set(mapUrl, "loading");
    mapRender.set(mapUrl, render);
    const done = (m: DecodedSourceMap | null) => {
      serverMaps.set(mapUrl, m);
      notify();
    };
    loader.loadMap!(fetchUrl).then(done, () => done(null));
  }

  /** What React Flight's lazy node holds once it has come: an element it had to wait for, such as a Client Component's. */
  function arrived(node: unknown): unknown {
    for (let hops = 0; hops < 5 && isObject(node) && isObject(node._payload) && node._payload.status === "fulfilled"; hops++) node = node._payload.value;
    return node;
  }

  /** Per props object, the element that holds it: filled once per `children` array, so a list of 3,000 rows is one scan per render. */
  const elementByProps = new WeakMap<object, object>();
  const indexed = new WeakSet<unknown[]>();
  function index(node: unknown, depth = 0): void {
    const children = arrived(node);
    if (Array.isArray(children)) {
      if (depth > 3 || indexed.has(children)) return;
      // One that is still on its way is looked for again.
      if (!children.some((child) => isObject(arrived(child)) && isObject((arrived(child) as Record<string, unknown>)._payload))) indexed.add(children);
      for (const child of children) index(child, depth + 1);
    } else if (isObject(children) && isObject(children.props)) elementByProps.set(children.props, children);
  }

  /**
   * The element a host fiber was last rendered from, while an ancestor's `children` still holds it.
   * A fiber keeps the `_debugStack` of the element it was first made from: after the server sends
   * the page again (the file changed), only the new element has a stack of the new module.
   */
  function elementOf(host: FiberLike, hints?: ReadHints): object | null {
    const props = host.memoizedProps;
    if (!isObject(props)) return null;
    let parent = parentOf(host, hints);
    for (let hops = 0; parent && hops < 12; hops++, parent = parentOf(parent, hints)) {
      const known = elementByProps.get(props);
      if (known) return known;
      const own = parent.memoizedProps;
      // A fragment's props are its children.
      index(Array.isArray(own) ? own : isObject(own) ? own.children : null);
    }
    return elementByProps.get(props) ?? null;
  }

  /**
   * #1372: where a Server Component wrote this host element, from the server stack React replayed
   * on it, through the module map Next's dev server hands out. `"server"` when it cannot be known.
   */
  function locateServer(fiber: FiberLike, win: Window | null, root: string, hints?: ReadHints): Outcome {
    return locateServerElement(committedHost(fiber, hints, true), win, root, hints);
  }

  /** The same for any fiber whose element the server made: a host element, or a Client Component a Server Component uses. */
  function locateServerElement(host: FiberLike, win: Window | null, root: string, hints?: ReadHints): Outcome {
    return locateServerStack(((elementOf(host, hints) ?? host) as { _debugStack?: unknown })._debugStack, host.type, win, root);
  }

  /**
   * The Server Component that made `host`, when `host` is a root of what that component drew: nothing above it was made
   * by the same use of the component. Its description keeps the stack of the element it was itself made from.
   */
  function serverRootOf(host: FiberLike, hints?: ReadHints): ServerInfo | null {
    const made = (elementOf(host, hints) as { _owner?: unknown } | null)?._owner ?? host._debugOwner;
    if (!isServerInfo(made)) return null;
    const same = (other: unknown) =>
      other === made ||
      (isServerInfo(other) && other.name === made.name && other.key === made.key && !!made.stack && String(other.stack) === String(made.stack));
    let parent = parentOf(host, hints);
    for (let hops = 0; parent && hops < 300; hops++, parent = parentOf(parent, hints)) if (same(parent._debugOwner)) return null;
    return made;
  }

  /** Where the server wrote the element whose stack `holder` is, of the type `type`. */
  function locateServerStack(holder: unknown, type: unknown, win: Window | null, root: string): Outcome {
    if (!isObject(holder)) return "server";
    const known = serverSettled.get(holder);
    if (known && known.root === root) return known.outcome;
    const settle = (outcome: OriginalPosition | "server") => {
      serverSettled.set(holder, { root, outcome });
      return outcome;
    };
    const frame = serverFrameOfStack(Array.isArray(holder) ? holder : holder.stack);
    // Only Next's App Router (its flight data, `self.__next_f`) has the endpoint the map is asked of.
    if (!frame || !win || !loader.loadMap || !("__next_f" in win)) return settle("server");
    let mapUrl: string;
    try {
      mapUrl = new URL(`/__nextjs_source-map?filename=${encodeURIComponent(frame.url)}`, win.location.href).href;
    } catch {
      return settle("server");
    }
    const versions = sourceVersionsOf(win);
    const render = versions.renders?.() ?? 0;
    const seen = stackRender.get(holder) ?? render;
    stackRender.set(holder, seen);
    const map = serverMaps.get(mapUrl);
    if (map === undefined) {
      fetchServerMap(mapUrl, mapUrl, render);
      return "pending";
    }
    if (map === "loading") {
      serverTried.get(mapUrl)?.add(holder);
      return "pending";
    }
    const mapped = mapRender.get(mapUrl)!;
    if (mapped < seen) {
      fetchServerMap(mapUrl, `${mapUrl}&v=${render}`, render);
      return "pending";
    }
    const at = map && positionIn(map, frame.line, frame.column);
    // The page has been rendered again since: its new elements are on their way.
    if (at && mapped > seen) return { ...at, contentHash: null };
    if (!at) return settle("server");
    // Not where this element is written: the map is another build's.
    if (/\.[cm]?[jt]sx?$/.test(at.source.split("?")[0]!) && !(at.mark && tagFits(at.mark.tag, type))) return settle("server");
    // The map's URL names the module, not its version. A position is settled only through a map of
    // the file's text now; through a map of another text it is given unsettled (and `check` calls it
    // stale), and a stack not seen at the last fetch has the map fetched again: the server has sent
    // the page again since, so its module was built again.
    const file = relativeToRoot(at.source, root);
    if (versions.available && file) {
      const now = versions.current(file);
      if (now === undefined) return "pending";
      if (now !== null && now !== at.contentHash) {
        if (serverTried.get(mapUrl)?.has(holder)) return at;
        serverTried.set(mapUrl, new WeakSet([holder]));
        fetchServerMap(mapUrl, `${mapUrl}&v=${encodeURIComponent(now)}`, render);
        return "pending";
      }
    }
    return settle(at);
  }

  const serverWait = new Map<string, { text: string | null; until: number }>();
  function serverIsComing(file: string, text: string | null): boolean {
    let wait = serverWait.get(file);
    if (wait?.text !== text) {
      const ms = options.serverWaitMs ?? SERVER_WAIT_MS;
      serverWait.set(file, (wait = { text, until: Date.now() + ms }));
      if (ms > 0) setTimeout(notify, ms + 50);
    }
    return Date.now() < wait!.until;
  }

  /** `at` as a place in the project, if the text it was worked out against is the file's text now. */
  function check(at: OriginalPosition, root: string, versions: SourceVersions | null, server = false): Checked {
    const file = relativeToRoot(at.source, root);
    if (!file) {
      // A deployed preview built elsewhere (#851): the proxy can tell where from this name (../build-root.ts).
      noteOutside(at.source, root);
      return null;
    }
    if (versions?.available) {
      const now = versions.current(file);
      if (now === undefined) return "pending";
      // A file the proxy cannot read, or a map that does not carry its text: it cannot be checked, so it is not given.
      if (now === null || at.contentHash === null || now !== at.contentHash) return server && serverIsComing(file, now) ? "pending" : "stale";
    }
    return { file, line: at.line, column: at.column, ...(at.mark ? { mark: at.mark } : {}) };
  }

  /**
   * The call that made the child a slot drew a clone of: the slot still holds the element it was handed. Null unless the
   * clone has everything that element has; a slot adds classes, styles and handlers of its own.
   */
  function handedOver(fiber: FiberLike, props: unknown, capture: Capture, hints?: ReadHints): CapturedCall | undefined {
    const slot = parentOf(fiber, hints)?.memoizedProps;
    const given = isObject(slot) ? slot.children : null;
    if (!isObject(given) || given.type !== fiber.type || !isObject(given.props) || !isObject(props)) return undefined;
    for (const [name, value] of Object.entries(given.props)) {
      if (props[name] !== value && !/^(?:className|style|ref|on[A-Z].*)$/.test(name)) return undefined;
    }
    const call = capture.lookup(given.props);
    return call && isObject(call.element) ? call : undefined;
  }

  /** A host fiber of a React 19 development build: a tag name as type, `_debugOwner` and no `_debugSource`. */
  function isHost19(fiber: unknown): fiber is FiberLike {
    return isObject(fiber) && typeof fiber.type === "string" && "_debugOwner" in fiber && !("_debugSource" in fiber);
  }

  function outcomeOf(
    fiber: FiberLike,
    root: string,
    hints?: ReadHints,
  ): { outcome: Outcome; capture: Capture | null; versions: SourceVersions | null; server?: true; owner?: unknown } {
    const props = domProps(fiber.stateNode);
    const { capture, versions, win } = pageOf(fiber.stateNode);
    const call = capture && props !== undefined ? capture.lookup(props) : undefined;
    if (call && isObject(call.element)) return { outcome: locateCall(call, capture!, root), capture, versions };
    const given = capture ? handedOver(committedHost(fiber, hints, true), props, capture, hints) : undefined;
    // A clone can be owned by the slot: what wrote it is the owner of the element it was made from.
    if (given) return { outcome: locateCall(given, capture!, root), capture, versions, owner: (given.element as { _owner?: unknown })._owner };
    if (!isServerElement(fiber)) return { outcome: "no-capture", capture, versions };
    return { outcome: locateServer(fiber, win, root, hints), capture, versions, server: true };
  }

  function read(fiber: unknown, root: string, hints?: ReadHints): RuntimeSource | StaleSource | null {
    try {
      if (!isHost19(fiber)) return null;
      const { outcome, capture, versions, server, owner: writer } = outcomeOf(fiber, root, hints);
      if (typeof outcome === "string" || (!capture && !server)) return null;
      const where = check(outcome, root, versions, server);
      if (where === null || where === "pending") return null;
      if (where === "stale") return "stale";
      const { mark, ...at } = where;
      const host = committedHost(fiber, hints, true);
      const made = writer ?? host._debugOwner;
      const owner = isObject(made) && typeof made.tag === "number" ? (made as FiberLike) : null;
      // #1372: a Server Component's element is owned by the server's description of the component (`{ name, env }`).
      const serverOwner = server && isObject(host._debugOwner) && typeof host._debugOwner.name === "string" ? host._debugOwner.name : "";
      const component = (owner && componentName(owner.type)) || serverOwner || fileBaseName(where.file);
      let usage: SourceLocation | null = null;
      let usageMark: SourceMark | undefined;
      let usageStale = false;
      const place = (at: Outcome, versions: SourceVersions | null, byServer = false): void => {
        const checked = typeof at === "string" ? null : check(at, root, versions, byServer);
        if (checked === "stale") usageStale = true;
        else if (checked && checked !== "pending") {
          const { mark: found, ...usageAt } = checked;
          usage = usageAt;
          usageMark = found;
        }
      };
      const instance = owner ? instanceRootOf(host, owner, hints) : null;
      const call = instance && capture ? capture.lookup(instance.memoizedProps) : undefined;
      if (call && capture && isObject(call.element)) {
        place(locateCall(call, capture, root), versions); // "pending": the element is stamped again when the map is in
      } else if (instance && isServerElement(instance)) {
        // A Client Component a Server Component uses: the server's stack names the place, as it does for a host element.
        const { versions, win } = pageOf(host.stateNode);
        place(locateServerElement(instance, win, root, hints), versions, true);
      } else if (server) {
        // A Server Component another one uses: no instance is on the client, and its description says where it was used.
        const info = serverRootOf(host, hints);
        const { versions, win } = pageOf(host.stateNode);
        if (info) place(locateServerStack(info.debugStack ?? info.stack, null, win, root), versions, true);
      }
      return { ...at, component, usage, ...(usageStale ? { usageStale } : {}), ...(mark ? { mark } : {}), ...(usageMark ? { usageMark } : {}) };
    } catch {
      return null; // internals of a shape this does not know
    }
  }

  function miss(fiber: unknown, root: string, hints?: ReadHints): MissReason | "pending" | null {
    try {
      if (!isHost19(fiber)) return null;
      const { outcome, versions, server } = outcomeOf(fiber, root, hints);
      if (typeof outcome === "string") return outcome;
      const where = check(outcome, root, versions, server);
      // null: a file outside the project (or in node_modules), which gets no stamp on purpose, so no reason.
      return where === "pending" || where === "stale" ? where : null;
    } catch {
      return null;
    }
  }

  /** #1611: the usage that rendered a host element that has no place of its own in the project. */
  function usage(fiber: unknown, root: string, hints?: ReadHints, memo?: UsageMemo): UsageSource | NoUsage | "pending" | "stale" | null {
    try {
      if (!isHost19(fiber)) return null;
      const { outcome, capture, versions, server } = outcomeOf(fiber, root, hints);
      if (outcome === "pending") return "pending";
      // #1530: a Server Component wrote it in a server file; a Client Component above it did not use it there.
      if (outcome === "server") return { defined: { from: "unknown" }, reason: "server" };
      // An element that has a place of its own in the project, only not right now: it is never given a usage instead.
      const mine = typeof outcome === "string" ? null : check(outcome, root, versions, server);
      if (mine !== null) return mine === "stale" ? "stale" : "pending";
      const defined: DefinedIn = (typeof outcome !== "string" && outsideFile(outcome.source, root)) || { from: "unknown" };
      const none: NoUsage = { defined, ...(typeof outcome === "string" ? { reason: outcome } : {}) };
      if (!capture) return none;
      const host = committedHost(fiber, hints, true);
      const locateInstance = (instance: FiberLike): InstanceLocation => {
        const call = capture.lookup(instance.memoizedProps) ?? handedOver(instance, instance.memoizedProps, capture, hints);
        if (!call || !isObject(call.element)) {
          // A package's Client Component that a Server Component uses (`<Image>` of next/image, `<Link>`): the server's stack names the place.
          if (!isServerElement(instance)) return null;
          const { versions, win } = pageOf(host.stateNode);
          const at = locateServerElement(instance, win, root, hints);
          if (at === "pending") return "pending";
          return typeof at === "string" ? null : check(at, root, versions, true);
        }
        const at = locateCall(call, capture, root); // by its argument on webpack and Turbopack (#1530)
        if (at === "pending") return "pending";
        return typeof at === "string" ? null : check(at, root, versions);
      };
      const found = nearestUsage(host, hints, locateInstance, memo);
      if (found === null) return none;
      if (typeof found === "string") return found;
      const by = usedBy(found.instance, hints, locateInstance);
      return { ...found, defined, ...(by ? { by } : {}), ...(typeof outcome === "string" ? { ownMiss: outcome } : {}) };
    } catch {
      return null;
    }
  }

  return {
    name: "react19",
    read,
    miss,
    usage,
    onUpdate(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const react19Reader: SourceReader = createReact19Reader();
