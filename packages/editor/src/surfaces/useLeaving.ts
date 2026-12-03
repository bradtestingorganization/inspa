/**
 * A list whose items leave on the 120 ms fade (master doc › V3-01 Motion › M4, the exit recipe): an item its store
 * drops stays rendered, `closing`, for SHEET_CLOSE_MS in its old place, then goes. Back in the list before then, it is
 * simply open again (liquid reverses the exit from where it is). New items join at the end (toasts: newest last).
 * Reduced motion keeps the fade (M8). Used by the toasts and the banner, whose own stores own their life.
 */
import { useEffect, useReducer, useRef } from "react";
import { SHEET_CLOSE_MS } from "../sheets/Sheet.js";

export interface Leaving<T> {
  item: T;
  closing: boolean;
}

export function useLeaving<T>(items: readonly T[], keyOf: (item: T) => string | number): Leaving<T>[] {
  const shown = useRef<Leaving<T>[]>([]);
  const timers = useRef(new Map<string | number, ReturnType<typeof setTimeout>>());
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  const current = new Map(items.map((i) => [keyOf(i), i] as const));
  const out: Leaving<T>[] = [];
  const seen = new Set<string | number>();
  for (const was of shown.current) {
    const k = keyOf(was.item);
    const now = current.get(k);
    out.push(now !== undefined ? { item: now, closing: false } : { item: was.item, closing: true });
    seen.add(k);
  }
  for (const i of items) if (!seen.has(keyOf(i))) out.push({ item: i, closing: false });
  shown.current = out;

  useEffect(() => {
    for (const { item, closing } of out) {
      const k = keyOf(item);
      const t = timers.current.get(k);
      if (!closing) {
        if (t) clearTimeout(t);
        timers.current.delete(k);
        continue;
      }
      if (t) continue;
      timers.current.set(
        k,
        setTimeout(() => {
          timers.current.delete(k);
          shown.current = shown.current.filter((o) => !(o.closing && keyOf(o.item) === k));
          rerender();
        }, SHEET_CLOSE_MS),
      );
    }
  });

  useEffect(() => {
    const all = timers.current;
    return () => {
      for (const t of all.values()) clearTimeout(t);
      all.clear();
    };
  }, []);

  return out;
}
