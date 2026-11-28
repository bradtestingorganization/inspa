/**
 * Usages on a page the build plugin stamped (#1611).
 *
 * The plugin writes `data-inspa-usage="file:line:col"` as a prop on every component element of
 * the project's own JSX (`<Button ...>`), and `data-inspa-src` on every host element it compiles.
 * An element it did not compile (a component from `node_modules`, `createElement`) has no stamp,
 * and one it compiled from a file outside the project folder (a sibling package of a workspace)
 * has a stamp that leads out of the project (`../../packages/ui/src/Button.tsx:5:5`). For both,
 * this reader finds the usage: the instance that made the element (or the nearest one in its line
 * of owners) whose props carry a `data-inspa-usage` inside the project (./usage.ts). Never the
 * nearest instance that merely shows it, such as a `<Providers>` around a Server Component's
 * elements (#1729).
 *
 * A host element can carry a `data-inspa-usage` of its own (#1729):
 * - its tag was chosen at run time (`const Heading = "h2"; <Heading>`, `<UI.Box>`): the plugin
 *   could not know it would be a host element and stamped it as a component. The usage is then
 *   where the element itself is written, so `read` gives it as the element's source;
 * - a component handed its props on to it (`<Link>`'s `<a>`): the usage is the component's, the
 *   same as the instance that made it carries, and `usage` gives it as that component's.
 * Either way the element keeps that place; a usage found at run time never replaces it.
 * Nothing else is read: the plugin's stamps are the plugin's.
 */
import { SRC_ATTRIBUTE, USAGE_ATTRIBUTE } from "../constants.js";
import { componentName, isObject, type FiberLike, type ReadHints } from "./fibers.js";
import { fileBaseName } from "./paths.js";
import type { DefinedIn, RuntimeSource, SourceLocation, SourceReader, UsageMemo } from "./types.js";
import { nearestUsage, ownerOf, type NearestUsage } from "./usage.js";

const LOCATION = /^(.+):(\d+):(\d+)$/;

/** True for a stamp's file that is not one of the project's own: it leads out of the project folder, is absolute, or is in `node_modules`. */
export function isOutsideStamp(src: string): boolean {
  const file = LOCATION.exec(src)?.[1] ?? src;
  return file.startsWith("../") || file.startsWith("/") || /^[A-Za-z]:[\\/]/.test(file) || file.split("/").includes("node_modules") || file.split("/").includes("..");
}

function projectLocation(value: unknown): SourceLocation | null {
  if (typeof value !== "string") return null;
  const m = LOCATION.exec(value);
  if (!m || isOutsideStamp(value)) return null;
  return { file: m[1]!, line: Number(m[2]), column: Number(m[3]) };
}

function definedBy(src: unknown): DefinedIn {
  const file = typeof src === "string" ? LOCATION.exec(src)?.[1] : undefined;
  if (!file || !isOutsideStamp(file)) return { from: "unknown" };
  const parts = file.split("/");
  const modules = parts.lastIndexOf("node_modules");
  if (modules >= 0 && parts[modules + 1]) {
    const first = parts[modules + 1]!;
    return { from: "package", name: first.startsWith("@") && parts[modules + 2] ? `${first}/${parts[modules + 2]}` : first };
  }
  return { from: "outside", path: file };
}

const sameLocation = (a: SourceLocation, b: SourceLocation) => a.file === b.file && a.line === b.line && a.column === b.column;

function propsOf(fiber: FiberLike): Record<string, unknown> {
  return isObject(fiber.memoizedProps) ? fiber.memoizedProps : {};
}

/** The usage of the instance that made `host` (./usage.ts). */
function usageByOwner(host: FiberLike, hints: ReadHints | undefined, memo: UsageMemo | undefined): NearestUsage | "pending" | "stale" | null {
  return nearestUsage(host, hints, (instance) => projectLocation(propsOf(instance)[USAGE_ATTRIBUTE]), memo);
}

/**
 * The place of a host element whose tag was chosen at run time (#1729): its own `data-inspa-usage`,
 * when no instance in its line of owners carries that same usage (one that does handed its props on to it).
 */
function ownTag(host: FiberLike, hints: ReadHints | undefined, memo: UsageMemo | undefined): SourceLocation | null {
  const own = projectLocation(propsOf(host)[USAGE_ATTRIBUTE]);
  if (!own) return null;
  const found = usageByOwner(host, hints, memo);
  return found !== null && typeof found !== "string" && sameLocation(found, own) ? null : own;
}

/** The name of the component that wrote a host element: its owner's, a Server Component's by the name React keeps, else the file's. */
function writerName(host: FiberLike, at: SourceLocation): string {
  const owner = ownerOf(host);
  if (owner && owner !== "server") return componentName(owner.type) || fileBaseName(at.file);
  const info = host._debugOwner as { name?: unknown } | null | undefined;
  return (owner === "server" && typeof info?.name === "string" && info.name) || fileBaseName(at.file);
}

const isHost = (fiber: unknown): fiber is FiberLike => isObject(fiber) && typeof fiber.type === "string";

export const pluginUsageReader: SourceReader = {
  name: "plugin-usage",
  /** Only for a host element whose tag was chosen at run time: the place the plugin stamped as its usage, which is its own JSX. */
  read(fiber, _root, hints): RuntimeSource | null {
    try {
      if (!isHost(fiber) || projectLocation(propsOf(fiber)[SRC_ATTRIBUTE])) return null;
      const at = ownTag(fiber, hints, undefined);
      return at ? { ...at, component: writerName(fiber, at), usage: null } : null;
    } catch {
      return null;
    }
  },
  usage(fiber, _root, hints, memo) {
    try {
      if (!isHost(fiber)) return null;
      const host = fiber;
      const props = propsOf(host);
      const defined = definedBy(props[SRC_ATTRIBUTE]);
      // `read` is not asked about an element whose own stamp leads out of the project: a usage of its own is still where it is written.
      const own = ownTag(host, hints, memo);
      if (own) return { ...own, component: writerName(host, own), defined, instance: host };
      const found = usageByOwner(host, hints, memo);
      if (found === null || typeof found === "string") return found ?? { defined };
      return { ...found, defined };
    } catch {
      return null;
    }
  },
};
