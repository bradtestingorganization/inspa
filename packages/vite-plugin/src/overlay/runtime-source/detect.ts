/**
 * Is React on this page, and which major version (#1420)? Read from the running page: the fibers
 * React leaves on its DOM nodes and, when there is one, the DevTools hook's renderer list.
 */
import { OVERLAY_ATTRIBUTE } from "../constants.js";

const HOOK = "__REACT_DEVTOOLS_GLOBAL_HOOK__";
const FIBER_KEY_PREFIX = "__reactFiber$";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/**
 * The fiber of the first element React rendered, in document order, or null when none of the
 * first `limit` elements of the body has one (React has not rendered yet, or is not here).
 */
export function findReactFiber(doc: Document, limit = 500): unknown {
  const all = doc.body?.getElementsByTagName("*");
  if (!all) return null;
  for (let i = 0; i < all.length && i < limit; i++) {
    const el = all[i]!;
    if (el.hasAttribute(OVERLAY_ATTRIBUTE)) continue;
    const bag = el as unknown as Record<string, unknown>;
    for (const key of Object.keys(bag)) {
      if (key.startsWith(FIBER_KEY_PREFIX) && bag[key]) return bag[key];
    }
  }
  return null;
}

function majorOf(version: unknown): number | undefined {
  const major = typeof version === "string" ? Number.parseInt(version, 10) : NaN;
  return Number.isInteger(major) && major > 0 ? major : undefined;
}

/**
 * The page's React major version, or undefined when it cannot be told.
 * - A renderer registered with the DevTools hook says its version (the hook has to exist before React loads).
 * - Else `window.React.version` (a UMD build).
 * - Else the shape of a development fiber: `_debugSource` exists up to React 18 and is gone in 19,
 *   which still has `_debugOwner`. Read this way, 17 and 18 look alike and are reported as 18.
 *   A production fiber has neither field: undefined.
 */
export function reactMajor(win: Window, fiber?: unknown): number | undefined {
  try {
    const hook = (win as unknown as Record<string, unknown>)[HOOK];
    const renderers = isObject(hook) ? hook.renderers : undefined;
    if (renderers instanceof Map || (isObject(renderers) && typeof (renderers as { values?: unknown }).values === "function")) {
      let highest: number | undefined;
      for (const renderer of (renderers as Map<unknown, unknown>).values()) {
        const major = isObject(renderer) ? majorOf(renderer.version) : undefined;
        if (major !== undefined && (highest === undefined || major > highest)) highest = major;
      }
      if (highest !== undefined) return highest;
    }
    const global = (win as unknown as { React?: unknown }).React;
    const fromGlobal = isObject(global) ? majorOf(global.version) : undefined;
    if (fromGlobal !== undefined) return fromGlobal;
  } catch {
    // A hook or global that throws on access says nothing; the fiber may.
  }
  if (!isObject(fiber)) return undefined;
  if ("_debugSource" in fiber) return 18;
  if ("_debugOwner" in fiber) return 19;
  return undefined;
}
