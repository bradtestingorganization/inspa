/**
 * Insert from the Library (#339), the overlay side: while the UI has asked to insert a
 * component (`inspa:insert-begin`), the hovered element shows where it would go: a line
 * before or after it, or a dashed box for inside. These helpers are pure (no overlay
 * state) so they are unit tested with jsdom.
 */
import type { InsertDropTarget, InsertWhere } from "./protocol.js";

/** Elements that can't hold children. */
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr", "textarea", "select", "svg", "path"]);

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where a drop at (`x`, `y`) on `rect` goes: the first quarter of the box (along the flow:
 * left to right in a row, else top to bottom) is `before`, the last quarter `after`, the
 * middle `inside` when the element can hold children (else the nearer half).
 */
export function insertWhere(rect: Box, x: number, y: number, opts: { horizontal: boolean; canInside: boolean }): InsertWhere {
  const size = opts.horizontal ? rect.width : rect.height;
  const at = opts.horizontal ? x - rect.left : y - rect.top;
  const f = size > 0 && Number.isFinite(at) ? Math.max(0, Math.min(1, at / size)) : 0.5;
  if (!opts.canInside) return f < 0.5 ? "before" : "after";
  // Thin elements: thirds, so each edge is still big enough to hit.
  const e = size < 24 ? 0.34 : 0.25;
  if (f < e) return "before";
  if (f > 1 - e) return "after";
  return "inside";
}

/** The indicator for a drop: a 3px line along the edge for before/after, the box itself for inside. */
export function indicatorBox(rect: Box, where: InsertWhere, horizontal: boolean): Box {
  if (where === "inside") return { ...rect };
  const t = 3;
  if (horizontal) {
    const left = where === "before" ? rect.left - t / 2 - 1 : rect.left + rect.width - t / 2 + 1;
    return { left, top: rect.top, width: t, height: rect.height };
  }
  const top = where === "before" ? rect.top - t / 2 - 1 : rect.top + rect.height - t / 2 + 1;
  return { left: rect.left, top, width: rect.width, height: t };
}

/** Does `el` sit in a row (flex/grid row of its parent, or inline flow)? */
export function flowsHorizontally(el: Element): boolean {
  const view = el.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== "function") return false;
  try {
    const own = view.getComputedStyle(el).display;
    if (own.startsWith("inline")) return true;
    const p = el.parentElement;
    if (!p) return false;
    const ps = view.getComputedStyle(p);
    if (/flex/.test(ps.display)) return !ps.flexDirection.startsWith("column");
    return false;
  } catch {
    return false;
  }
}

export function canHoldChildren(el: Element): boolean {
  return !VOID_TAGS.has(el.tagName.toLowerCase());
}

interface Fiber {
  type: unknown;
  memoizedProps?: unknown;
  return: Fiber | null;
}

/**
 * The call site (`data-inspa-usage`) of the component instance `el` is the root element of,
 * read from React's fiber: `<header>` rendered by `<PageHeader data-inspa-usage="…">` gives
 * that usage, so "after the page header" lands next to `<PageHeader … />` in the page, not
 * inside PageHeader.tsx. Undefined when `el` is nested inside another element of its component,
 * or React internals aren't there.
 */
export function instanceUsage(el: Element): string | undefined {
  const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
  if (!key) return undefined;
  let fiber = ((el as unknown as Record<string, Fiber | undefined>)[key] ?? null)?.return ?? null;
  for (let hops = 0; fiber && hops < 30; hops++, fiber = fiber.return) {
    if (typeof fiber.type === "string") return undefined; // a host parent: `el` isn't a root
    if (typeof fiber.type !== "function" && !(fiber.type && typeof fiber.type === "object")) continue;
    const props = fiber.memoizedProps as Record<string, unknown> | null | undefined;
    const usage = props && typeof props["data-inspa-usage"] === "string" ? (props["data-inspa-usage"] as string) : undefined;
    if (usage) return usage;
  }
  return undefined;
}

/** What `inspa:insert-drop` names: the element, and the source location to insert at. */
export function dropTarget(el: Element): InsertDropTarget {
  const src = el.getAttribute("data-inspa-src") ?? "";
  const usage = el.getAttribute("data-inspa-usage") ?? instanceUsage(el);
  const component = el.getAttribute("data-inspa-component") ?? "";
  return {
    src,
    ...(usage ? { usage } : {}),
    component,
    tag: el.tagName.toLowerCase(),
    site: usage ?? src,
  };
}
