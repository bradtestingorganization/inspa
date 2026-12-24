/**
 * M7 for any list (V3-06 MO-LS-5): drop one of these into a list (its parent, which must be positioned) and the list
 * has ONE highlight pill, `[data-glide=list-hover]`, that glides on snap to the row under the pointer or focus. The
 * rows (`rows`, a selector) keep no hover fill of their own (rail.css). The list's offsets place it, so it scrolls
 * with the rows.
 */
import { useLayoutEffect, useRef } from "react";
import { useGlidePill } from "./useGlidePill.js";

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
