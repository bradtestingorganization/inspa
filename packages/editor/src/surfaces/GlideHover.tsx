/**
 * M7 for any list (V3-06 MO-LS-5): drop one of these into a list (its parent, which must be positioned) and the list
 * has ONE highlight pill, `[data-glide=list-hover]`, that glides on snap to the row under the pointer or focus. The
 * rows (`rows`, a selector) keep no hover fill of their own (rail.css). The list's offsets place it, so it scrolls
 * with the rows.
 */
import { useLayoutEffect, useRef } from "react";
import { glideTo, useGlidePill } from "./useGlidePill.js";

/**
 * V3-06 MO-LS-15: a filter row's ONE ink marker (`[data-glide=filter]`): it sits under the pressed filter and glides
 * to the next one on snap when another is pressed; the pressed button draws no fill of its own (rail.css). Drop it into
 * the filter row (its parent).
 */
export function FilterThumb({
  on: pick = '[aria-pressed="true"]',
  name = "filter",
  className = "ed-filter-hl",
  attrs = ["aria-pressed", "aria-current"],
}: {
  on?: string;
  name?: string;
  className?: string;
  /** The attributes whose change moves it (the composer's / list: aria-selected). */
  attrs?: string[];
} = {}) {
  const thumb = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const m = thumb.current;
    const row = m?.parentElement;
    if (!m || !row) return;
    const place = (instant: boolean) => {
      const on = row.querySelector<HTMLElement>(pick);
      if (!on) {
        delete m.dataset.on;
        return;
      }
      glideTo(m, on, instant);
    };
    place(true);
    const mo = new MutationObserver(() => place(false));
    mo.observe(row, { subtree: true, attributes: true, attributeFilter: attrs, childList: true });
    return () => mo.disconnect();
  }, []);
  return <span ref={thumb} className={className} data-glide={name} aria-hidden="true" />;
}

export function GlideHover({ rows, name = "list-hover" }: { rows: string; name?: string }) {
  const pill = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLElement | null>(null);
  // Before useGlidePill's effect runs: the list is this pill's parent.
  useLayoutEffect(() => {
    box.current = pill.current?.parentElement ?? null;
  }, []);
  useGlidePill(box, pill, rows);
  return <span ref={pill} className="ed-list-hl" data-glide={name} aria-hidden="true" />;
}
