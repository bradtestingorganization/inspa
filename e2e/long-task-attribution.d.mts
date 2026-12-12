// Types for e2e/long-task-attribution.mjs (#416), so the perf spec type-checks.
/** One script of a long animation frame, copied out of the page (PerformanceScriptTiming's fields). */
export interface LongTaskScript {
  invoker: string;
  invokerType: string;
  sourceURL: string;
  sourceFunctionName: string;
  sourceCharPosition: number;
  duration: number;
  forcedStyleAndLayoutDuration: number;
}
/** A `longtask` or `long-animation-frame` entry over 50 ms, copied out of the page as a plain record. */
export interface LongTaskEntry {
  entryType: "longtask" | "long-animation-frame";
  /** The document whose observer saw it. */
  href: string;
  startTime: number;
  duration: number;
  /** long-animation-frame only. */
  blockingDuration?: number;
  renderStart?: number;
  styleAndLayoutStart?: number;
  scripts?: LongTaskScript[];
  /**
   * longtask only: its culprit, "self" for the observing document's own task, else where it ran (such as
   * "cross-origin-descendant" for the live app, whose container still reads "window", #1781).
   */
  name?: string;
  /** longtask only: its first attribution's container. */
  container?: { type: string; src: string; name: string };
  /** The part the page owns (`owned`), as the in-page observer computed it. */
  owned?: number;
}
export interface Attributed {
  entry: LongTaskEntry;
  /** For a `longtask` entry: the long animation frame it ran in, when there was one. */
  frame?: LongTaskEntry;
}
export const LONG_MS: number;
export function attributed(entries: LongTaskEntry[], value: number, by?: (e: LongTaskEntry) => number): Attributed | undefined;
export function owned(entry: LongTaskEntry): number;
export function frameOf(entries: LongTaskEntry[], task: LongTaskEntry): LongTaskEntry | undefined;
export function ownedAll(entries: LongTaskEntry[]): number[];
export function split(frame: LongTaskEntry): { script: number; styleAndLayout: number; render: number; other: number };
export function scriptLine(s: LongTaskScript): string;
export function attributionLine(a: Attributed, top?: number): string;
