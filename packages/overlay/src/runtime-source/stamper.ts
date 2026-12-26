/**
 * The runtime stamper (#1419): after each React commit, write on every host element that has none
 * the stamps the build plugin would have written (`stampJsx`, ../../transform.ts):
 *   data-inspa-src="src/A.tsx:42:5"  data-inspa-component="A"  [data-inspa-usage="src/Page.tsx:9:7"]
 * so the rest of the overlay (findStamped, layers, matching, edits ...) works unchanged.
 *
 * Two ways to hear about a commit:
 * - the DevTools hook (`__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot`). React only talks to a
 *   hook that exists when React loads, so this needs the stamper installed before React (or
 *   another hook already there: the DevTools extension, react-refresh). The stamper then walks
 *   the committed fiber tree.
 * - a MutationObserver otherwise: it stamps the elements React added, finding each one's fiber on
 *   the DOM node (`__reactFiber$...`).
 * The stamper starts with both, and drops the observer at the first commit the hook reports.
 *
 * A reader that answers later (React 19 waits for a module's source map, #1422) says so through
 * `onUpdate`, and the page is stamped again then.
 *
 * A stamp is only on the page while its location is true of the file as it is now (./versions.ts,
 * #1422). At every hot update the readers stop answering until each file's version is known again,
 * so the stamps come off before React renders the update and go back on when they are confirmed.
 * An element whose location is known to be of an older text of its file gets no stamp, and
 * `data-inspa-stale` says so (`src`: the element itself; `usage`: only its call site).
 *
 * It only ever writes an attribute that is absent or that it wrote itself: a build-plugin stamp
 * is never touched, and an element that has a `data-inspa-src` from elsewhere is left alone
 * entirely. Nothing inside `[data-inspa-overlay]` is stamped.
 */
import { sourceRoot } from "./build-root.js";
import {
  COMPONENT_ATTRIBUTE,
  NO_SOURCE_ATTRIBUTE,
  OVERLAY_ATTRIBUTE,
  SRC_ATTRIBUTE,
  STALE_ATTRIBUTE,
  USAGE_ATTRIBUTE,
  USAGE_OF_ATTRIBUTE,
} from "../constants.js";
import type { FiberLike, ReadHints } from "./fibers.js";
import { noteMarks } from "./marks.js";
import { notePlacement, placementOf, type Placement } from "./placed.js";
import { isOutsideStamp } from "./plugin-usage.js";
import { hostBetween, sameInstance } from "./usage.js";
import { react18Reader } from "./react18.js";
import { react19Reader } from "./react19/reader.js";
import {
  formatLocation,
  MISS_REASONS,
  type NoUsage,
  type RuntimeSource,
  type SourceReader,
  type StaleSource,
  type UnstampedCounts,
  type UsageMemo,
  type UsageSource,
} from "./types.js";
import { sourceVersionsOf } from "./versions.js";

/** Tried in order for each element; the first reader that knows the source wins. */
export const DEFAULT_READERS: readonly SourceReader[] = [react18Reader, react19Reader];

export interface RuntimeStamperOptions {
  /** Default {@link DEFAULT_READERS}. */
  readers?: readonly SourceReader[];
  /** The project root. Default: `window.__INSPA__.root`, read at each pass (it may be set after install). */
  root?: string;
  /**
   * Make a DevTools hook when the page has none. Default true. With false (a page of the build
   * plugin, #1611) only a hook that is already there is listened to, and nothing is added to the window.
   */
  makeHook?: boolean;
}

export interface RuntimeStamper {
  /** How commits are heard about right now: `hook` once the DevTools hook has reported one, `observer` until then. */
  readonly mode: "hook" | "observer";
  /** Stamp everything on the page now (found through the DOM). Returns the number of elements whose stamps changed. */
  stamp(): number;
  /** True when the source stamp on `el` was written by this stamper (not by the build plugin). */
  owns(el: Element): boolean;
  /**
   * The page's React elements that have no source stamp, counted by the reason a reader gives
   * (`no-capture`, `no-stack`, `placeholder`, `server`, `no-map`), and `pending`: how many are
   * waiting for a source map. Counted now, from the DOM; elements no reader has a reason for are left out.
   */
  unstamped(): UnstampedCounts;
  /** Stop stamping. Stamps already written stay. */
  dispose(): void;
}

/** The parts of a fiber the walk needs; the same in React 18 and 19. */
interface FiberNode {
  type?: unknown;
  stateNode?: unknown;
  child?: FiberNode | null;
  sibling?: FiberNode | null;
  return?: FiberNode | null;
  alternate?: FiberNode | null;
  /** On a root, `isDehydrated`; on a `<Suspense>`, `dehydrated`; anything else on other fibers. */
  memoizedState?: { isDehydrated?: unknown; dehydrated?: unknown } | null;
}

interface DevToolsHook {
  onCommitFiberRoot?: (this: unknown, ...args: unknown[]) => unknown;
  [key: string]: unknown;
}

const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const FIBER_KEY_PREFIX = "__reactFiber$";
type Stamps = { src?: string; component?: string; usage?: string; usageOf?: string; stale?: string; noSource?: string };

const isElement = (v: unknown): v is Element => typeof v === "object" && v !== null && (v as Node).nodeType === 1;

/**
 * The least a React renderer needs from the DevTools hook to report its commits. Only made when
 * the page has no hook yet (with the DevTools extension, the extension's hook is there first).
 *
 * It lists its `renderers`, so it also answers `getFiberRoots(rendererID)` with that renderer's
 * mounted roots, as the DevTools hook does: app code that walks the renderers calls it, and without
 * it the page breaks (react-router-devtools, in epic-stack, #622). The early script's hook
 * (./react19/capture.ts) is the same; keep the two in step.
 */
function createHook(): DevToolsHook {
  const renderers = new Map<number, unknown>();
  const roots = new Map<number, Set<unknown>>();
  const getFiberRoots = (id: number): Set<unknown> => {
    let set = roots.get(id);
    if (!set) roots.set(id, (set = new Set()));
    return set;
  };
  let nextId = 0;
  return {
    renderers,
    supportsFiber: true,
    inject(renderer: unknown) {
      const id = ++nextId;
      renderers.set(id, renderer);
      return id;
    },
    getFiberRoots,
    onScheduleFiberRoot() {},
    onCommitFiberRoot(id: unknown, root: unknown) {
      try {
        const element = (root as { current?: { memoizedState?: { element?: unknown } | null } } | null)?.current?.memoizedState?.element;
        if (element == null) getFiberRoots(id as number).delete(root);
        else getFiberRoots(id as number).add(root);
      } catch {
        // a root of another shape: not listed
      }
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
  };
}

export function installRuntimeStamper(doc: Document = document, options: RuntimeStamperOptions = {}): RuntimeStamper {
  const win = doc.defaultView as (Window & { [HOOK]?: DevToolsHook; __INSPA__?: { root?: unknown; buildRoot?: unknown } }) | null;
  const readers = options.readers ?? DEFAULT_READERS;
  /** What this stamper wrote on each element: an attribute still holding that value is ours to update. */
  const written = new WeakMap<Element, Stamps>();
  let mode: "hook" | "observer" = "observer";
  let disposed = false;
  /** `__reactFiber$<random>`: one key per React renderer, so the last one found is tried first. */
  let fiberKey: string | undefined;

  function projectRoot(): string | undefined {
    if (options.root) return options.root;
    // A deployed preview (#851): its locations are read against the folder it was built in (./build-root.ts).
    return sourceRoot(win?.__INSPA__);
  }

  /** The number of the last commit whose tree held each fiber: tells a fiber's copy in the page from its other one. */
  const lastCommit = new WeakMap<object, number>();
  let commits = 0;
  const hints: ReadHints = { committed: (fiber) => lastCommit.get(fiber) };

  function read(fiber: unknown, root: string): RuntimeSource | StaleSource | null {
    for (const reader of readers) {
      const source = reader.read(fiber, root, hints);
      if (source) return source;
    }
    return null;
  }

  /** `server` for an element a Server Component made (#1530): no reader will ever have its source. */
  function neverSource(fiber: unknown, root: string): "server" | undefined {
    for (const reader of readers) {
      const reason = reader.miss?.(fiber, root, hints);
      if (reason) return reason === "server" ? "server" : undefined;
    }
    return undefined;
  }

  /** #1611: for an element no reader has a source for, the usage that rendered it (the first reader that knows the node answers). */
  function readUsage(fiber: unknown, root: string, memo: UsageMemo): UsageSource | NoUsage | "pending" | "stale" | null {
    for (const reader of readers) {
      const usage = reader.usage?.(fiber, root, hints, memo);
      if (usage) return usage;
    }
    return null;
  }

  /**
   * Set, change or (for `undefined`) remove one attribute, unless someone else wrote it.
   * `force`: the element's stamps are the build plugin's and lead out of the project (#1611), so they are replaced.
   */
  function put(el: Element, attr: string, key: keyof Stamps, value: string | undefined, mine: Stamps, force = false): boolean {
    const current = el.getAttribute(attr);
    if (current !== null && current !== mine[key] && !force) return false;
    if (value === undefined) {
      if (current === null) return false;
      el.removeAttribute(attr);
      delete mine[key];
      return true;
    }
    if (current === value) {
      mine[key] = value;
      return false;
    }
    el.setAttribute(attr, value);
    mine[key] = value;
    return true;
  }

  function stampElement(el: Element, fiber: unknown, root: string, memo: UsageMemo): boolean {
    let mine = written.get(el);
    const src = el.getAttribute(SRC_ATTRIBUTE);
    // A source stamp that isn't ours: the build plugin's. The element is its business, unless the
    // stamp leads out of the project (a sibling package of a workspace): that is not a source the
    // project has, so the element is treated as one with no source of its own.
    const foreign = src !== null && src !== mine?.src;
    if (foreign && !isOutsideStamp(src)) return false;
    const answer = foreign ? null : read(fiber, root);
    const usage = answer ? null : readUsage(fiber, root, memo);
    // #1530: a Server Component's element, when no usage in the project is known for it either.
    const never = answer || (usage !== null && (typeof usage === "string" || "instance" in usage)) ? undefined : neverSource(fiber, root);
    if (!answer && !usage && !mine && !never) return false;
    if (!mine) written.set(el, (mine = {}));
    const source = answer === "stale" ? null : answer;

    // No source of its own (#1611): the usage that rendered it, on the root element of that
    // instance; the instance's other elements belong to that root; and with no usage, nothing.
    let used: UsageSource | null = null;
    let placement: Placement | null = null;
    if (usage && typeof usage !== "string") {
      if ("instance" in usage) {
        const above = hostBetween(fiber as FiberLike, usage.instance as FiberLike, hints);
        const known = above ? placementOf(above) : undefined;
        const rootEl =
          known && "usageOf" in known && sameInstance(known.usageOf.instance, usage.instance)
            ? above
            : known && "root" in known && sameInstance(known.instance, usage.instance)
              ? known.root
              : null;
        if (rootEl) placement = { root: rootEl, instance: usage.instance };
        else {
          used = usage;
          placement = {
            usageOf: { component: usage.component, defined: usage.defined, instance: usage.instance, ...(usage.ownMiss ? { reason: usage.ownMiss } : {}) },
          };
        }
      } else placement = { none: usage };
    }
    notePlacement(el, placement);

    // A DOM node React reuses for a different JSX element keeps our old stamps: they are rewritten here.
    const a = put(el, SRC_ATTRIBUTE, "src", source ? formatLocation(source) : used ? formatLocation(used) : undefined, mine, foreign);
    const b = put(el, COMPONENT_ATTRIBUTE, "component", source ? source.component : used ? (used.by ?? used).component : undefined, mine, foreign);
    const c = put(el, USAGE_ATTRIBUTE, "usage", source?.usage ? formatLocation(source.usage) : used?.by ? formatLocation(used.by) : undefined, mine, foreign);
    const d = put(el, USAGE_OF_ATTRIBUTE, "usageOf", used ? used.component : undefined, mine);
    noteMarks(
      el,
      source
        ? { ...(source.mark ? { mark: source.mark } : {}), ...(source.usage && source.usageMark ? { usageMark: source.usageMark } : {}) }
        : used?.mark
          ? { mark: used.mark, ...(used.by?.mark ? { usageMark: used.by.mark } : {}) }
          : null,
    );
    const stale = answer === "stale" || usage === "stale" ? "src" : source?.usageStale ? "usage" : undefined;
    if (stale !== undefined || mine.stale !== undefined) put(el, STALE_ATTRIBUTE, "stale", stale, mine);
    if (never !== undefined || mine.noSource !== undefined) put(el, NO_SOURCE_ATTRIBUTE, "noSource", never, mine);
    return a || b || c || d;
  }

  /**
   * Every host fiber under (and including) `top`, in the committed tree. The walk goes down
   * `child` and across `sibling` only, with its own stack: a fiber's `return` can point into the
   * other (stale) tree after an update, so climbing by it can leave the committed tree.
   */
  function stampFibers(top: FiberNode, root: string): number {
    let count = 0;
    const commit = ++commits;
    const memo: UsageMemo = new Map();
    const stack: FiberNode[] = [top];
    for (let node = stack.pop(); node; node = stack.pop()) {
      lastCommit.set(node, commit); // parents before children: a reader asked about a child finds its parent marked
      if (node !== top && node.sibling) stack.push(node.sibling);
      if (typeof node.type === "string" && isElement(node.stateNode)) {
        if (node.stateNode.hasAttribute(OVERLAY_ATTRIBUTE)) continue; // the overlay's own subtree
        if (stampElement(node.stateNode, node, root, memo)) count++;
      }
      if (node.child) stack.push(node.child);
    }
    return count;
  }

  function fiberOf(el: Element): unknown {
    const bag = el as unknown as Record<string, unknown>;
    if (fiberKey && bag[fiberKey]) return bag[fiberKey];
    for (const key of Object.keys(bag)) {
      if (key.startsWith(FIBER_KEY_PREFIX)) {
        fiberKey = key;
        return bag[key];
      }
    }
    return undefined;
  }

  /**
   * React has put its fiber on a server-rendered element but not finished comparing it with what the app renders (the
   * page, or a `<Suspense>` in it, whose hydration was put off or started again): a stamp now would be reported as a
   * mismatch. The commit that finishes it stamps it.
   */
  function hydrating(fiber: unknown): boolean {
    for (let node = fiber as FiberNode | null | undefined; node; node = node.return) {
      // Either copy of the root's fiber; the one React has on the page says how it is.
      if (!node.return) return (node.stateNode as { current?: FiberNode | null } | null | undefined)?.current?.memoizedState?.isDehydrated === true;
      if (mode !== "hook") continue; // nothing says which fibers were committed: only the root can tell
      if (dehydrated(node)) return true;
      if (lastCommit.has(node)) return false;
      if (dehydrated(node.alternate)) return true;
      if (node.alternate && lastCommit.has(node.alternate)) return false;
    }
    return false;
  }
  const dehydrated = (node: FiberNode | null | undefined): boolean => !!node?.memoizedState?.dehydrated;

  /** `el` and everything under it, through the fibers React leaves on its DOM nodes. */
  function stampDom(top: Element, root: string): number {
    if (top.closest(`[${OVERLAY_ATTRIBUTE}]`)) return 0;
    let count = 0;
    const memo: UsageMemo = new Map();
    const visit = (el: Element) => {
      if (el.hasAttribute(OVERLAY_ATTRIBUTE)) return;
      const fiber = fiberOf(el);
      if (fiber && !hydrating(fiber) && stampElement(el, fiber, root, memo)) count++;
      for (let child = el.firstElementChild; child; child = child.nextElementSibling) visit(child);
    };
    visit(top);
    return count;
  }

  function stamp(): number {
    const root = projectRoot();
    if (disposed || !root || !doc.documentElement) return 0;
    return stampDom(doc.documentElement, root);
  }

  function unstamped(): UnstampedCounts {
    const counts = { pending: 0 } as UnstampedCounts;
    for (const reason of MISS_REASONS) counts[reason] = 0;
    const root = projectRoot();
    if (disposed || !root || !doc.documentElement) return counts;
    const visit = (el: Element) => {
      if (el.hasAttribute(OVERLAY_ATTRIBUTE)) return;
      const fiber = el.hasAttribute(SRC_ATTRIBUTE) ? undefined : fiberOf(el);
      if (fiber) {
        for (const reader of readers) {
          const reason = reader.miss?.(fiber, root, hints);
          if (reason && reason in counts) {
            counts[reason]++;
            break;
          }
        }
      }
      for (let child = el.firstElementChild; child; child = child.nextElementSibling) visit(child);
    };
    visit(doc.documentElement);
    return counts;
  }

  // A reader whose answer arrived late: stamp what it said null for. And the files' versions: at a
  // hot update they are forgotten (every stamp comes off, here and now), and stamps go back on as they are confirmed.
  const restamp = () => {
    try {
      stamp();
    } catch {
      // never break the caller over a stamp
    }
  };
  const unsubscribe = readers.map((reader) => reader.onUpdate?.(restamp));
  try {
    if (win) unsubscribe.push(sourceVersionsOf(win).onUpdate(restamp));
  } catch {
    // a window that cannot hold the service: locations are not checked
  }

  // ── MutationObserver: until (and unless) the hook reports a commit ──
  const Observer = (win as unknown as { MutationObserver?: typeof MutationObserver } | null)?.MutationObserver;
  let observer: MutationObserver | null = Observer
    ? new Observer((records) => {
        const root = projectRoot();
        if (disposed || !root) return;
        for (const record of records) {
          for (const node of Array.from(record.addedNodes)) {
            if (isElement(node) && node.isConnected) stampDom(node, root);
          }
        }
      })
    : null;
  observer?.observe(doc, { childList: true, subtree: true });
  const stopObserving = () => {
    observer?.disconnect();
    observer = null;
  };

  // ── DevTools hook ──
  function onCommit(fiberRoot: unknown): void {
    const committed = fiberRoot as { current?: FiberNode | null; containerInfo?: unknown } | null;
    if (disposed || !committed?.current) return;
    const container = committed.containerInfo as Node | null | undefined;
    if (container && container !== doc && container.ownerDocument !== doc) return; // a root in another document
    if (mode !== "hook") {
      mode = "hook";
      stopObserving();
    }
    const root = projectRoot();
    if (root) stampFibers(committed.current, root);
  }

  let hook: DevToolsHook | undefined;
  let previous: DevToolsHook["onCommitFiberRoot"];
  let wrapped: DevToolsHook["onCommitFiberRoot"];
  if (win) {
    try {
      hook = win[HOOK];
      if (!hook && options.makeHook === false) throw new Error("no hook");
      if (!hook) {
        hook = createHook();
        Object.defineProperty(win, HOOK, { value: hook, configurable: true, writable: true, enumerable: false });
      }
      previous = hook.onCommitFiberRoot;
      const before = previous;
      wrapped = function (this: unknown, ...args: unknown[]) {
        const result = typeof before === "function" ? before.apply(this, args) : undefined;
        try {
          onCommit(args[1]);
        } catch {
          // Never break a React commit over a stamp.
        }
        return result;
      };
      hook.onCommitFiberRoot = wrapped;
    } catch {
      hook = undefined; // a frozen hook: the observer does the work
    }
  }

  // Whatever is on the page already (installed after the first render).
  stamp();

  return {
    get mode() {
      return mode;
    },
    stamp,
    owns: (el) => {
      const mine = written.get(el)?.src;
      return mine !== undefined && el.getAttribute(SRC_ATTRIBUTE) === mine;
    },
    unstamped,
    dispose() {
      disposed = true;
      for (const stop of unsubscribe) stop?.();
      stopObserving();
      // Put the hook back as it was, unless someone wrapped it after us (they still call through; we no-op).
      if (hook && hook.onCommitFiberRoot === wrapped && typeof previous === "function") hook.onCommitFiberRoot = previous;
    },
  };
}
