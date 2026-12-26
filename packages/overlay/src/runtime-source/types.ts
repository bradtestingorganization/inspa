/**
 * Runtime source (#1419): where an element comes from, read from the running page instead of
 * from stamps a build plugin wrote.
 *
 * One small interface, {@link SourceReader}, sits between "how a framework version records an
 * element's source" and "writing the stamps on the DOM" (./stamper.ts). React 18 keeps it on the
 * fiber (`_debugSource`, ./react18.ts). React 19 removed that field, so its reader is a second
 * implementation next to it (./react19/reader.ts, #1422).
 */

import type { ReadHints } from "./fibers.js";
import type { SourceMark } from "./hash.js";

/** A place in a source file. `file` is POSIX and relative to the project root; `line` and `column` are 1-based. */
export interface SourceLocation {
  file: string;
  line: number;
  column: number;
}

/** What the build plugin's three stamps say about one host element. */
export interface RuntimeSource extends SourceLocation {
  /** The component that rendered the element (`data-inspa-component`). */
  component: string;
  /** The call site of that component instance, when the element is the instance's root (`data-inspa-usage`). */
  usage: SourceLocation | null;
  /**
   * True when the element has a call site but it cannot be given: it was written in a file whose
   * text has changed since (the component did not render again, e.g. a `memo` that skipped).
   */
  usageStale?: boolean;
  /** What is written at the element's location, in the text the location was read against (./hash.ts). The server checks it (#1422). */
  mark?: SourceMark;
  /** The same for `usage`. */
  usageMark?: SourceMark;
}

/**
 * `read`'s answer for an element whose own location is known to be out of date: it was made
 * before its file last changed and has not been made again (kept in state or in a ref).
 */
export type StaleSource = "stale";

/**
 * Where the component an element belongs to is defined, when that is not a file of the project (#1611):
 * `package` (an installed package, `name`), `outside` (a file outside the project folder, e.g. a
 * sibling package of a workspace, `path` from the project root), or `unknown` (nothing records where
 * the element is written: `createElement`, `cloneElement`, a prebuilt library).
 */
export type DefinedIn = { from: "package"; name: string } | { from: "outside"; path: string } | { from: "unknown" };

/**
 * For a host element with no source of its own (#1611): the USAGE that rendered it. That is the
 * nearest component instance above it whose JSX is written in a file of the project; the location is
 * that JSX (`<Button ...>` in src/App.tsx), never an element around it.
 */
export interface UsageSource extends SourceLocation {
  /** The name of the component used there. */
  component: string;
  /** What is written at the location (./hash.ts), as for {@link RuntimeSource.mark}. */
  mark?: SourceMark;
  /** Where the element itself is written. */
  defined: DefinedIn;
  /**
   * #1704: why the element has no source of its own, when a reader knows (`unread-stack`: written in
   * the project, but the browser's stack has no frame of the JSX call, as in WebKit for a tail call).
   * Not named `reason`, which would make this type a subtype of {@link NoUsage}.
   */
  ownMiss?: MissReason;
  /**
   * The project's own component this usage is all of (`SelectTrigger`, whose code is one `<SelectPrimitive.Trigger>`),
   * and where that one is used: what the element is on the page.
   */
  by?: SourceLocation & { component: string; mark?: SourceMark };
  /** The framework's node of that component instance (for React: its fiber, the copy that is in the page). */
  instance: object;
}

/** Why an element with no source of its own has no usage either: it cannot be selected, and this says why. */
export interface NoUsage {
  /** A reader's reason for the missing source, when it has one. */
  reason?: MissReason;
  defined: DefinedIn;
}

/** What a pass of the stamper shares between the elements it asks about (./usage.ts). */
export type UsageMemo = Map<object, unknown>;

/** Reads the source of one host element from a framework's internals. */
export interface SourceReader {
  /** For logs and tests, e.g. `react18`. */
  readonly name: string;
  /**
   * @param fiber the framework's node for a host element (for React: the fiber whose `stateNode` is the element)
   * @param root  the project root (`window.__INSPA__.root`), absolute
   * @param hints what the stamper knows about the fibers it has seen (./fibers.ts)
   * @returns null when this reader can't tell: not its kind of node, no source recorded, or a file outside the project;
   *   `"stale"` when it can tell the location it has is of an older text of the file
   */
  read(fiber: unknown, root: string, hints?: ReadHints): RuntimeSource | StaleSource | null;
  /**
   * For a reader that cannot always answer at once (React 19 waits for a module's source map,
   * #1422): `read` stays synchronous and returns null in the meantime, and `listener` is called
   * when elements it said null for may have a source now. Returns the unsubscribe function.
   */
  onUpdate?(listener: () => void): () => void;
  /**
   * Why `read` has no source for this node: a {@link MissReason}, `"pending"` while the answer is
   * on its way (see `onUpdate`), or null when the node is not this reader's kind or is left out on
   * purpose (a file outside the project).
   */
  miss?(fiber: unknown, root: string, hints?: ReadHints): MissReason | "pending" | null;
  /**
   * For a host element `read` has no source for (#1611): the usage that rendered it, a
   * {@link NoUsage} when none can be established, `"pending"` while the answer is on its way,
   * `"stale"` when the usage is known but is of an older text of its file, or null when the node is
   * not this reader's kind. `memo`: one map per pass of the stamper.
   */
  usage?(fiber: unknown, root: string, hints?: ReadHints, memo?: UsageMemo): UsageSource | NoUsage | "pending" | "stale" | null;
}

/**
 * Why a React 19 element has no source (#1422). Nothing is guessed in any of these cases:
 * - `no-capture`: the element was not made through the wrapped `jsxDEV` (the early script did not run
 *   before the app, or the element comes from `createElement`, `cloneElement` or a prebuilt library);
 * - `no-stack`: the element has no `_debugStack` (React 19.0.x);
 * - `unread-stack` (#1688): the element has a stack, and it does not say where the element is written: a shape
 *   this does not know, or a browser that keeps no frame of the JSX call (JavaScriptCore, for a call in tail
 *   position) on a page where the source argument cannot be proven right either;
 * - `placeholder`: React's shared stack for elements past its cap of 10,000 a second;
 * - `server`: the element was made in a Server Component;
 * - `no-map`: the module has no source map, or the map has nothing for the frame;
 * - `stale`: the element was made before its file last changed, and has not been made again;
 * - `no-argument` (webpack, Turbopack, #1530): the JSX transform passed `jsxDEV` no source argument.
 * On webpack and Turbopack `no-map` also covers a module version whose text is not known, or whose
 * text has no tag where the argument points.
 */
export type MissReason = "no-capture" | "no-stack" | "unread-stack" | "placeholder" | "server" | "no-map" | "stale" | "no-argument";

export const MISS_REASONS: readonly MissReason[] = ["no-capture", "no-stack", "unread-stack", "placeholder", "server", "no-map", "stale", "no-argument"];

/** Host elements without a source stamp, by reason, and how many are still waiting for a source map. */
export type UnstampedCounts = Record<MissReason, number> & { pending: number };

/** `src/A.tsx:42:5`: the format of `data-inspa-src` and `data-inspa-usage` (see `stampJsx`). */
export function formatLocation(loc: SourceLocation): string {
  return `${loc.file}:${loc.line}:${loc.column}`;
}
