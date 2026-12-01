/**
 * M7 "One highlight that glides" (master doc › V3-01 Motion; V3-05 MO-ISL-10): a list or menu has ONE highlight pill
 * that glides to the row under the pointer or keyboard focus on the snap spring (liquid.glide); rows have no hover
 * background of their own. The pill is the group's `[data-glide=<name>]` marker, absolutely placed in the container
 * (the container is its offsetParent), sized to the rows.
 *
 * Coordinates are layout offsets inside the container, never viewport rects, so the pill lands right while the
 * container itself is still scaling in or has moved since: liquid.glide measures its marker's base once (its first
 * call) and moves it by `toRect - base`, so the target given here is that same base plus the row's layout offset.
 * Until the container reaches data-state=open (and under reduced motion) the pill jumps instead of gliding.
 */
import { liquid } from "@inspa/kit/motion";
import { type RefObject, useEffect } from "react";

type Base = { left: number; top: number; width: number; height: number };

/** Each marker's base as liquid.glide caches it (its untransformed box at its first glide). */
const bases = new WeakMap<HTMLElement, Base>();

/**
 * Glides `marker` onto `target` (both laid out in the same offsetParent), by layout offsets: right even while their
 * container is scaling in or has moved since the first glide. `instant` jumps (the first placement, a container not
 * open yet). Shows the marker (`data-on`).
 */
export function glideTo(marker: HTMLElement, target: HTMLElement, instant = false): void {
  let base = bases.get(marker);
  if (!base) {
    // The marker's own box with its transform cleared: what liquid.glide caches on its first call.
    const saved = marker.style.transform;
    marker.style.transform = "";
    const r = marker.getBoundingClientRect();
    marker.style.transform = saved;
    base = { left: r.left, top: r.top, width: r.width || 1, height: r.height || 1 };
    bases.set(marker, base);
  }
  // glide translates by `to - base` in the marker's own (untransformed) px, so the offsets go in unscaled.
  const to = {
    left: base.left + (target.offsetLeft - marker.offsetLeft),
    top: base.top + (target.offsetTop - marker.offsetTop),
    width: base.width * (target.offsetWidth / (marker.offsetWidth || 1)),
    height: base.height * (target.offsetHeight / (marker.offsetHeight || 1)),
  };
  const shown = marker.dataset.on !== undefined;
  marker.dataset.on = "";
  void liquid.glide(marker, to, shown && !instant ? { spring: "snap" } : { reduce: true });
}

export function useGlidePill(container: RefObject<HTMLElement | null>, pill: RefObject<HTMLElement | null>, rows: string): void {
  useEffect(() => {
    const box = container.current;
    const marker = pill.current;
    if (!box || !marker) return;
    let at: HTMLElement | null = null;
    const move = (row: HTMLElement) => {
      if (row === at) return;
      at = row;
      const settled = box.dataset.state === undefined || box.dataset.state === "open";
      glideTo(marker, row, !settled);
    };
    const target = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>(rows) : null);
    const onOver = (e: Event) => {
      const row = target(e);
      if (row && box.contains(row) && !row.matches("[aria-disabled=true], :disabled")) move(row);
    };
    const onLeave = () => {
      // The pill stays on the focused row; with focus elsewhere it goes.
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>(rows) : null;
      if (focused && box.contains(focused)) return move(focused);
      at = null;
      delete marker.dataset.on;
    };
    box.addEventListener("pointerover", onOver);
    box.addEventListener("focusin", onOver);
    box.addEventListener("pointerleave", onLeave);
    // A row focused before this ran (the menu focuses its first row on open).
    const first = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>(rows) : null;
    if (first && box.contains(first)) move(first);
    return () => {
      box.removeEventListener("pointerover", onOver);
      box.removeEventListener("focusin", onOver);
      box.removeEventListener("pointerleave", onLeave);
    };
  }, [container, pill, rows]);
}
