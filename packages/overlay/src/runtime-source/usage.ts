/**
 * The usage that rendered an element with no source of its own (#1611).
 *
 * An element can lack a source for many reasons: its component is in a sibling package of the
 * workspace or in `node_modules`, it was made with `createElement` or `cloneElement`, its file is
 * outside the project folder, or the page's React records no location at all (19.0.x). Such an
 * element is never given the location of an element around it. It is given the place where the
 * component it belongs to is USED in the project's own files. When there is none, it has no
 * location and cannot be selected.
 *
 * "The component it belongs to" is the component that MADE it (#1729): its owner (`_debugOwner`,
 * which React keeps in development builds), or the owner of that owner, and so on, while each one
 * has no place in the project (a component of a package that a component of the package made). It
 * is never merely the nearest component above it in the page: a component that only shows what it
 * is given (`<Providers>{children}</Providers>`, a dialog, a layout) did not make its `children`,
 * and its usage is not theirs. An element a Server Component made has the server's description of
 * that component as its owner, not a fiber: no instance on the client made it, so it has no usage.
 *
 * The walk goes up by `parentOf` (./fibers.ts), so it stays among the fibers that are in the page and
 * finds each owner's copy that is in the page (the other one can hold an earlier render).
 */
import { COMPONENT_TAGS, componentName, instanceRootOf, parentOf, type FiberLike, type ReadHints } from "./fibers.js";
import type { SourceMark } from "./hash.js";
import type { SourceLocation, UsageMemo, UsageSource } from "./types.js";

/** Where a component instance's own JSX is written: in the project (a location), not in it or not known (null), or not yet / no longer certain. */
export type InstanceLocation = (SourceLocation & { mark?: SourceMark }) | "pending" | "stale" | null;

export interface NearestUsage extends SourceLocation {
  component: string;
  mark?: SourceMark;
  instance: FiberLike;
}

/** ReactWorkTags: the root of a tree, and a portal into another DOM node. */
const HOST_ROOT = 3;
const HOST_PORTAL = 4;
const MAX_HOPS = 10_000;

/**
 * What made the element (or component instance) of `fiber`: the fiber of the component whose render
 * created it, `"server"` when a Server Component did (React 19 keeps the server's description of it,
 * an object with a `name` or an `env`, not a fiber), or null when nothing records it (a production
 * build, an element made outside any render).
 */
export function ownerOf(fiber: FiberLike): FiberLike | "server" | null {
  const owner = fiber._debugOwner;
  if (typeof owner !== "object" || owner === null) return null;
  const o = owner as Record<string, unknown>;
  if (typeof o.tag === "number") return owner as FiberLike;
  return typeof o.name === "string" || "env" in o ? "server" : null;
}

/**
 * The component instance that made `fiber`'s element, or the nearest instance above that one in
 * its line of owners, whose JSX `locate` places in the project (#1729: never one that only passed
 * the element on). `"stale"` / `"pending"` when the nearest one that has a place cannot give it now:
 * a farther instance is not used instead. Null when no owner on the client has a place, or the
 * element was made by a Server Component.
 * `memo` (one per pass over the page): the answer for an element whose owner is the key.
 */
export function nearestUsage(
  fiber: FiberLike,
  hints: ReadHints | undefined,
  locate: (instance: FiberLike) => InstanceLocation,
  memo?: UsageMemo,
): NearestUsage | "pending" | "stale" | null {
  const passed: FiberLike[] = [];
  let answer: NearestUsage | "pending" | "stale" | null = null;
  let want = ownerOf(fiber);
  if (memo && want && want !== "server") {
    const known = memo.get(want) ?? (want.alternate ? memo.get(want.alternate) : undefined);
    if (known !== undefined) return known as NearestUsage | "pending" | "stale" | null;
  }
  // Every owner is above the element in the page, nearer owners first: one climb finds each one's copy that is in the page.
  let parent = want && want !== "server" ? parentOf(fiber, hints) : null;
  for (let hops = 0; parent && want && want !== "server" && hops < MAX_HOPS; hops++, parent = parentOf(parent, hints)) {
    if (!sameInstance(parent, want)) continue;
    const known = memo?.get(parent) ?? (parent.alternate ? memo?.get(parent.alternate) : undefined);
    if (known !== undefined) {
      answer = known as NearestUsage | "pending" | "stale" | null;
      break;
    }
    passed.push(parent);
    const at = typeof parent.tag === "number" && COMPONENT_TAGS.has(parent.tag) ? locate(parent) : null;
    if (at !== null) {
      answer = typeof at === "string" ? at : { ...at, component: componentName(parent.type) || "Component", instance: parent };
      break;
    }
    want = ownerOf(parent);
  }
  // Every owner passed on the way has the same answer: the next element it made does not walk again.
  if (memo) for (const one of passed) memo.set(one, answer);
  return answer;
}

/** Where the project's component that draws nothing round `instance` is itself used, or null: see {@link UsageSource.by}. */
export function usedBy(instance: FiberLike, hints: ReadHints | undefined, locate: (instance: FiberLike) => InstanceLocation): UsageSource["by"] | null {
  // A clone of what the component around it was handed (a slot's child): that component did not write it.
  const handed = (parentOf(instance, hints)?.memoizedProps as { children?: { type?: unknown } } | null | undefined)?.children;
  if (handed && handed.type === instance.type) return null;
  const owner = ownerOf(instance);
  const root = owner && owner !== "server" ? instanceRootOf(instance, owner, hints) : null;
  const at = root && locate(root);
  return at && typeof at === "object" ? { ...at, component: componentName(root.type) || "Component" } : null;
}

/**
 * The host element (DOM node) directly above `fiber` and under `instance`, or null when `fiber` is
 * a root element of that instance: nothing but components, fragments and the like between the two,
 * or a portal (whose content is somewhere else in the page).
 */
export function hostBetween(fiber: FiberLike, instance: FiberLike, hints?: ReadHints): Element | null {
  let parent = parentOf(fiber, hints);
  for (let hops = 0; parent && hops < MAX_HOPS; hops++, parent = parentOf(parent, hints)) {
    if (parent === instance || (instance.alternate && parent === instance.alternate)) return null;
    if (parent.tag === HOST_PORTAL || parent.tag === HOST_ROOT) return null;
    if (typeof parent.type === "string") {
      const node = parent.stateNode as Element | null;
      return node && node.nodeType === 1 ? node : null;
    }
  }
  return null;
}

/** True when two fibers are the same instance (one may be the other's copy). */
export function sameInstance(a: object, b: object): boolean {
  return a === b || (a as FiberLike).alternate === b || (b as FiberLike).alternate === a;
}
