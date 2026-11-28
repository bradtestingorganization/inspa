/** What the React 18 and React 19 readers share about fibers (#1419, #1422). */

/** The fields of a fiber the readers look at; the same in React 18 and 19. */
export interface FiberLike {
  tag?: unknown;
  type?: unknown;
  stateNode?: unknown;
  memoizedProps?: unknown;
  return?: FiberLike | null;
  child?: FiberLike | null;
  sibling?: FiberLike | null;
  alternate?: FiberLike | null;
  _debugOwner?: unknown;
  _debugSource?: unknown;
}

/** What the stamper knows and a reader may use. */
export interface ReadHints {
  /**
   * The number of the last commit whose tree held this fiber, or undefined when none was seen.
   * Of a fiber's two copies, the one seen in the later commit is the one in the page now.
   */
  committed?(fiber: object): number | undefined;
}

/** ReactWorkTags of fibers that are component instances: function, class, indeterminate (React 18), forwardRef, memo, simple memo. */
export const COMPONENT_TAGS = new Set([0, 1, 2, 11, 14, 15]);

const PROPS_KEY_PREFIX = "__reactProps$";
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

let propsKey: string | undefined;
/** The props of the render React committed last, which it keeps on the DOM node (`__reactProps$...`). */
export function domProps(node: unknown): unknown {
  if (!isObject(node)) return undefined;
  if (propsKey && propsKey in node) return node[propsKey];
  for (const key of Object.keys(node)) {
    if (key.startsWith(PROPS_KEY_PREFIX)) {
      propsKey = key;
      return node[key];
    }
  }
  return undefined;
}

/**
 * The copy of a host fiber that is in the page (`__reactFiber$...` on the node is set once and can
 * be either copy): the one the stamper saw in the later commit. When it saw neither, and
 * `byDomProps` is set, the one that holds the props on its DOM node. That is right on React 19,
 * which writes `__reactProps$...` at every commit; React 18 only writes it when an attribute
 * changed, so there the node's props can be those of an earlier render.
 */
export function committedHost<T extends FiberLike>(fiber: T, hints: ReadHints | undefined, byDomProps: boolean): T {
  const other = (fiber.alternate ?? null) as T | null;
  if (!other) return fiber;
  const a = hints?.committed?.(fiber);
  const b = hints?.committed?.(other);
  if (a !== b) return (a ?? -1) > (b ?? -1) ? fiber : other;
  if (!byDomProps) return fiber;
  const props = domProps(fiber.stateNode);
  return props !== undefined && fiber.memoizedProps !== props && other.memoizedProps === props ? other : fiber;
}

/** What a reader needs from the page a DOM node is in. */
export interface PageOf<C> {
  capture: C | null;
  win: Window | null;
}

/** The window of a DOM node and its capture (`window.__INSPA_R19__`, when `isCapture` knows it). */
export function createPageLookup<C>(isCapture: (value: Record<string, unknown>) => boolean): (node: unknown) => PageOf<C> {
  return (node) => {
    try {
      const win = (node as { ownerDocument?: { defaultView?: unknown } } | null)?.ownerDocument?.defaultView;
      if (!isObject(win)) return { capture: null, win: null };
      const capture = win.__INSPA_R19__;
      return { capture: isObject(capture) && isCapture(capture) ? (capture as unknown as C) : null, win: win as unknown as Window };
    } catch {
      return { capture: null, win: null };
    }
  };
}

/** `Button`, also through `memo(...)` and `forwardRef(...)`; `displayName` wins. "" for an anonymous function. */
export function componentName(type: unknown, depth = 0): string {
  if (typeof type === "function") {
    const fn = type as { displayName?: unknown; name?: unknown };
    if (typeof fn.displayName === "string" && fn.displayName) return fn.displayName;
    return typeof fn.name === "string" ? fn.name : "";
  }
  if (!isObject(type) || depth > 4) return "";
  if (typeof type.displayName === "string" && type.displayName) return type.displayName;
  return componentName(type.render ?? type.type, depth + 1);
}

function hasChild(parent: FiberLike, child: FiberLike): boolean {
  let hops = 0;
  for (let c = parent.child ?? null; c && hops < 100_000; c = c.sibling ?? null, hops++) if (c === child) return true;
  return false;
}

/** The parent of a fiber that is in the page, itself in the page: `return` can point at the parent's other copy. */
export function parentOf(fiber: FiberLike, hints?: ReadHints): FiberLike | null {
  const parent = fiber.return ?? null;
  if (!parent) return null;
  const other = parent.alternate ?? null;
  if (!other) return parent;
  const a = hints?.committed?.(parent);
  const b = hints?.committed?.(other);
  if (a !== b) return (a ?? -1) > (b ?? -1) ? parent : other;
  // No commit was seen (the stamper works from the DOM): both copies hold the same props unless the
  // parent has rendered since, and only then does it matter which one this is.
  if (other.memoizedProps === parent.memoizedProps) return parent;
  return hasChild(parent, fiber) || !hasChild(other, fiber) ? parent : other;
}

/**
 * The copy of `owner` that is in the page when the element of `fiber` is a root of that instance
 * (nothing but fragments, providers and the like between them), else null.
 */
export function instanceRootOf(fiber: FiberLike, owner: FiberLike, hints?: ReadHints): FiberLike | null {
  let parent = parentOf(fiber, hints);
  for (let hops = 0; parent && hops < 50; hops++, parent = parentOf(parent, hints)) {
    if (parent === owner || (owner.alternate && parent === owner.alternate)) return parent;
    if (typeof parent.type === "string") return null; // inside another element of the component
    if (typeof parent.tag === "number" && COMPONENT_TAGS.has(parent.tag)) return null; // a child handed to another component
  }
  return null;
}
