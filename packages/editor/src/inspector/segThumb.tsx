/**
 * One gliding thumb per segmented control and tab list (master doc › V3-01 Motion › M7, glide; V3-07 Inspector ›
 * Tabs, Applies to; MO-INS-4, MO-INS-5): `[data-glide="seg-thumb"]` carries the paper chip and travels between the
 * items on snap (liquid.glide, transform only). The items have no chip of their own.
 *
 * The thumb is laid out at the item's own size and only its place moves, so its corners and shadow are never stretched,
 * and a track that moves or scales as a whole (the sheet entering, the body scrolling) never puts it off its item.
 * The first placement, a resize and reduced motion place it at once.
 */
import { liquid, prefersReducedMotion } from "@inspa/kit/motion";
import { type RefObject, useLayoutEffect, useRef } from "react";

/** Moves `thumb` onto `on` in their shared track: on snap when `animate`, else at once. */
export function placeThumb(thumb: HTMLElement, on: HTMLElement, animate: boolean, reduced = false): void {
  thumb.style.width = `${on.offsetWidth}px`;
  thumb.style.height = `${on.offsetHeight}px`;
  const target = { left: on.offsetLeft - thumb.offsetLeft, top: on.offsetTop - thumb.offsetTop, width: on.offsetWidth, height: on.offsetHeight };
  void liquid.glide(thumb, target, animate ? { offset: true, spring: "snap", reduce: false } : { offset: true, reduce: true });
  if (animate) return;
  // An instant placement still names the token it moves with (V3-01's contract), unless reduced motion said fade.
  if (!reduced) thumb.dataset.motion = "snap";
}

/**
 * Keeps the track's thumb on its current item (`[aria-checked=true]` but not a switch, `[aria-selected=true]` or `[aria-pressed=true]`): it glides when the
 * current item changes, and follows a resize of the track at once.
 */
export function useSegThumb(track: RefObject<HTMLElement | null>, current: string | null, glide = "seg-thumb"): void {
  const reduced = prefersReducedMotion();
  const last = useRef<string | null | undefined>(undefined);
  const seen = useRef("");
  useLayoutEffect(() => {
    const t = track.current;
    const thumb = t?.querySelector<HTMLElement>(`:scope > [data-glide="${glide}"]`);
    // Not laid out (a hidden segment): nothing to measure until it shows again.
    if (!t || !thumb || !t.offsetParent) return;
    const on = t.querySelector<HTMLElement>(
      ':scope > [aria-checked="true"]:not([role="switch"]), :scope > [aria-selected="true"], :scope > [aria-pressed="true"]',
    );
    thumb.hidden = !on;
    if (!on) {
      last.current = null;
      return;
    }
    // A render that changed nothing leaves a glide in flight alone; the same item at a new size (a count arrived) is
    // followed at once.
    const geo = `${on.offsetLeft},${on.offsetWidth},${on.offsetTop},${on.offsetHeight}`;
    if (last.current === current && seen.current === geo) return;
    const animate = last.current !== undefined && last.current !== null && last.current !== current && !reduced;
    last.current = current;
    seen.current = geo;
    placeThumb(thumb, on, animate, reduced);
  });
  useLayoutEffect(() => {
    const t = track.current;
    if (!t || typeof ResizeObserver === "undefined") return;
    let w = t.offsetWidth;
    const ro = new ResizeObserver(() => {
      if (t.offsetWidth === w) return;
      w = t.offsetWidth;
      const thumb = t.querySelector<HTMLElement>(`:scope > [data-glide="${glide}"]`);
      const on = t.querySelector<HTMLElement>(
        ':scope > [aria-checked="true"]:not([role="switch"]), :scope > [aria-selected="true"], :scope > [aria-pressed="true"]',
      );
      if (thumb && on) placeThumb(thumb, on, false, reduced);
    });
    ro.observe(t);
    return () => ro.disconnect();
  }, [track, reduced, glide]);
}

/** The thumb element: first in its track, under the items. */
export function SegThumb() {
  return <span className="ed-seg-thumb" data-glide="seg-thumb" aria-hidden="true" />;
}
