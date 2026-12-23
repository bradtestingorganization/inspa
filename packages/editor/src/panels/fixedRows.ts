/**
 * V3-06 MO-LS-12, Checks › Fix (or Dismiss): the row's dot becomes a check at once, the row stays where it is for
 * 300 ms, then fades and slides 8 px left (120 ms), and the rows below move up. The page's next audit (after the hot
 * reload) no longer lists the fixed value, so the row the person saw is held here until its exit has played: this is
 * the held row's state, pure and unit tested (fixedRows.test.ts); ChecksPanel drives it with timers.
 */
import { dur } from "@inspa/kit/motion";
import { useCallback, useEffect, useRef, useState } from "react";

/** How long a fixed row shows its check before it leaves, and how long its exit runs. */
export const FIXED_HOLD_MS = 300;
export const FIXED_EXIT_MS = dur.fade;

export type HeldPhase = "fixed" | "leaving";

export interface Held<T> {
  row: T;
  /** Where it was in its list when it was fixed. */
  index: number;
  phase: HeldPhase;
}

/**
 * The rows to draw: today's rows, plus every held row the audit no longer lists, put back at the index it had (so
 * nothing below it moves until it has left). A held row the audit still lists is drawn from today's data.
 */
export function withHeld<T>(rows: readonly T[], keyOf: (r: T) => string, held: ReadonlyMap<string, Held<T>>): T[] {
  if (!held.size) return [...rows];
  const out = [...rows];
  const present = new Set(rows.map(keyOf));
  const missing = [...held.entries()].filter(([k]) => !present.has(k)).sort((a, b) => a[1].index - b[1].index);
  for (const [, h] of missing) out.splice(Math.min(h.index, out.length), 0, h.row);
  return out;
}

/** Holds fixed rows through their check and exit (MO-LS-12). `fix(row)` starts it; `phaseOf(key)` says where it is. */
export function useFixedRows<T>(rows: readonly T[], keyOf: (r: T) => string, reduced: boolean) {
  const [held, setHeld] = useState<ReadonlyMap<string, Held<T>>>(() => new Map());
  // Rows that have left but that the audit still lists (the write's reload hasn't come back yet): not drawn.
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(
    () => () => {
      for (const t of timers.current) clearTimeout(t);
    },
    [],
  );
  const later = (ms: number, run: () => void) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      run();
    }, ms);
    timers.current.add(t);
  };
  const keyRef = useRef(keyOf);
  keyRef.current = keyOf;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const drop = useCallback((key: string) => {
    setHeld((h) => {
      const next = new Map(h);
      next.delete(key);
      return next;
    });
    setGone((g) => new Set(g).add(key));
  }, []);
  const fix = useCallback(
    (row: T) => {
      const key = keyRef.current(row);
      const index = rowsRef.current.findIndex((r) => keyRef.current(r) === key);
      setHeld((h) => new Map(h).set(key, { row, index: Math.max(0, index), phase: "fixed" }));
      if (reduced) return later(FIXED_HOLD_MS, () => drop(key));
      later(FIXED_HOLD_MS, () => setHeld((h) => (h.has(key) ? new Map(h).set(key, { ...h.get(key)!, phase: "leaving" }) : h)));
      later(FIXED_HOLD_MS + FIXED_EXIT_MS, () => drop(key));
    },
    [reduced, drop],
  );
  /** The write failed: the row stays, as it was. */
  const restore = useCallback((row: T) => {
    const key = keyRef.current(row);
    setHeld((h) => {
      const next = new Map(h);
      next.delete(key);
      return next;
    });
    setGone((g) => {
      const next = new Set(g);
      next.delete(key);
      return next;
    });
  }, []);
  // Forget a gone row once the audit stops listing it (a later finding with the same key is new).
  useEffect(() => {
    if (!gone.size) return;
    const present = new Set(rows.map(keyOf));
    if ([...gone].some((k) => !present.has(k))) setGone((g) => new Set([...g].filter((k) => present.has(k))));
  }, [rows, keyOf, gone]);
  const shown = withHeld(rows, keyOf, held).filter((r) => !gone.has(keyOf(r)) || held.has(keyOf(r)));
  return { shown, fix, restore, phaseOf: (key: string): HeldPhase | undefined => held.get(key)?.phase, gone };
}
