/**
 * V3-04 Focus and keyboard, the DOM half (master doc › V3-04): the five regions (`[data-region]` on each landmark,
 * `data-focused` on the one that holds focus), F6 and ⇧F6 walking them (nextRegion, focus.ts) with the one region glow
 * gliding from region to region (MO-FO-2), and the editor's two live regions (one polite, one assertive) that
 * announce where focus went.
 *
 * Entering the canvas focuses the canvas itself, never a control in a frame's header; with nothing selected it selects
 * the first frame, so the keys that follow (Tab, ↵) have a ring to walk from.
 */
import { flipTo, settleMs, springLinear, springs } from "@inspa/kit/motion";
import { useEffect, useRef } from "react";
import { nextRegion, REGIONS, type Region } from "./focus.js";
import { useDocApi, useViewApi } from "./stores.js";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The glow holds this long after F6, then fades (V3-04 › Region glow). */
export const GLOW_HOLD_MS = 900;

function isRegion(v: string | undefined): v is Region {
  return !!v && (REGIONS as readonly string[]).includes(v);
}

/** The region `el` is in, or null. */
export function regionOf(el: Element | null): Region | null {
  const r = el?.closest<HTMLElement>("[data-region]")?.dataset.region;
  return isRegion(r) ? r : null;
}

/** The regions on screen now: present, not hidden, not inert, with a box. */
function openRegions(): Map<Region, HTMLElement> {
  const out = new Map<Region, HTMLElement>();
  for (const el of document.querySelectorAll<HTMLElement>("[data-region]")) {
    const r = el.dataset.region;
    if (!isRegion(r) || out.has(r)) continue;
    if (el.closest("[inert], [data-hidden], [aria-hidden='true']")) continue;
    const b = el.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) continue;
    if (getComputedStyle(el).visibility === "hidden") continue;
    out.set(r, el);
  }
  return out;
}

/**
 * Give the canvas region focus (F6, Esc out of the composer). It is made focusable only here, never by a static
 * tabindex: a click on the canvas doesn't move focus, so the focus change (and the style work of `:focus-within` up the
 * whole editor) isn't paid on every press of the pointer (perf T-MO-08). False when there is no canvas.
 */
export function focusCanvas(): boolean {
  const el = document.querySelector<HTMLElement>('[data-region="canvas"]');
  if (!el) return false;
  if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
  el.focus({ preventScroll: true });
  return true;
}

let pulseTimer = 0;

/** MO-FO-4: Esc leaving the composer back to the canvas pulses the active selection ring once on snap. */
export function pulseSelection(): void {
  const sel = document.querySelector<HTMLElement>('[data-testid="editor-sel"]');
  if (!sel) return;
  window.clearTimeout(pulseTimer);
  delete sel.dataset.pulse;
  void sel.offsetWidth;
  sel.dataset.pulse = "focus";
  const clear = () => {
    window.clearTimeout(pulseTimer);
    if (sel.dataset.pulse === "focus") delete sel.dataset.pulse;
  };
  sel.addEventListener("animationend", clear, { once: true });
  pulseTimer = window.setTimeout(clear, 350);
}

let politeEl: HTMLElement | null = null;
let urgentEl: HTMLElement | null = null;

/**
 * Say `text` in the editor's live region: polite, unless `urgent` (V3-04: "never assertive except 'A run needs you'").
 * Cleared first, so the same words said twice are heard twice.
 */
export function announce(text: string, urgent = false): void {
  const el = urgent ? urgentEl : politeEl;
  if (!el) return;
  el.textContent = "";
  requestAnimationFrame(() => {
    el.textContent = text;
  });
}

/** What F6 says on landing in a region: its name, and for the inspector what it shows. */
function landingWords(r: Region, el: HTMLElement): string {
  const name = el.getAttribute("aria-label") ?? r;
  if (r !== "inspector") return name;
  const what = el.querySelector('[data-testid="inspector-target"]')?.textContent?.trim();
  return what ? `${name}. ${what}.` : `${name}.`;
}

export function Regions() {
  const view = useViewApi();
  const doc = useDocApi();
  const glow = useRef<HTMLDivElement>(null);
  const focusRing = useRef<HTMLDivElement>(null);
  const polite = useRef<HTMLDivElement>(null);
  const urgent = useRef<HTMLDivElement>(null);

  useEffect(() => {
    politeEl = polite.current;
    urgentEl = urgent.current;
    return () => {
      politeEl = null;
      urgentEl = null;
    };
  }, []);

  // data-focused: the one region that holds focus; MO-FO-1: editor-focus-ring enters on :focus-visible outside canvas.
  useEffect(() => {
    let lastShown: HTMLElement | null = null;
    const hideRing = () => {
      const r = focusRing.current;
      if (!r || r.hidden || r.dataset.state === "closing") return;
      r.dataset.state = "closing";
      lastShown = null;
      for (const a of r.getAnimations?.() ?? []) a.cancel();
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const done = () => {
        if (r.dataset.state === "closing") {
          r.dataset.state = "closed";
          r.hidden = true;
        }
      };
      const a = r.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: reduced ? 120 : 80, easing: "linear", fill: "forwards" });
      if (a) {
        a.onfinish = done;
        a.oncancel = done;
      } else {
        done();
      }
    };
    const showRing = (el: HTMLElement) => {
      const r = focusRing.current;
      if (!r) return;
      for (const a of r.getAnimations?.() ?? []) a.cancel();
      const b = el.getBoundingClientRect();
      if (b.width < 1 || b.height < 1) return;
      const cs = getComputedStyle(el);
      const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
      r.hidden = false;
      r.style.left = `${b.left}px`;
      r.style.top = `${b.top}px`;
      r.style.width = `${b.width}px`;
      r.style.height = `${b.height}px`;
      r.style.borderRadius = cs.borderRadius;
      r.dataset.motion = reduced ? "fade" : "snap";
      r.dataset.state = "open";
      lastShown = el;
      r.animate?.(
        reduced
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [
              { opacity: 0, scale: 1.08 },
              { opacity: 1, scale: 1 },
            ],
        reduced ? { duration: 120, easing: "linear" } : { duration: settleMs(springs.snap), easing: springLinear(springs.snap) },
      );
    };
    const mark = () => {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const at = active?.closest<HTMLElement>("[data-region]") ?? null;
      for (const el of document.querySelectorAll<HTMLElement>("[data-region][data-focused]")) if (el !== at) el.removeAttribute("data-focused");
      if (at && !at.hasAttribute("data-focused")) at.setAttribute("data-focused", "");
      // Inner inputs whose parent box draws the focus ring (.v-cbox, search bars) suppress their own outline. The
      // frame rename field draws its own and moves with the canvas and grows as you type: a ring placed once would
      // stay behind at its first size and place (#1418).
      // A button inside the composer's line (a target chip's ×, #1310) is not the field: it gets the ring like any button.
      const suppressed =
        !!active?.closest(".ed-comp .v-ctext, .ed-comp .ed-cline, .ed-keys-filter, .ed-rail .v-search, .v-fh-rename") && !(active instanceof HTMLButtonElement);
      const visible = !!active && !!active.closest(".ed") && !active.classList.contains("ed-canvas") && !suppressed && active.matches(":focus-visible");
      if (visible && active) {
        if (active !== lastShown) showRing(active);
      } else {
        hideRing();
      }
    };
    const later = () => requestAnimationFrame(mark);
    const onPointer = () => {
      if (lastShown) hideRing();
    };
    document.addEventListener("focusin", mark);
    document.addEventListener("focusout", later);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("focusin", mark);
      document.removeEventListener("focusout", later);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);

  useEffect(() => {
    let fadeTimer = 0;
    let shown: HTMLElement | null = null;
    let lit: Region | null = null;

    const fade = () => {
      window.clearTimeout(fadeTimer);
      const g = glow.current;
      if (!g || g.dataset.state === "closed" || g.dataset.state === "closing") return;
      g.dataset.state = "closing";
      const done = () => {
        if (g.dataset.state === "closing") {
          g.dataset.state = "closed";
          g.hidden = true;
          shown = null;
          lit = null;
        }
      };
      const a = g.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 120 : 220,
        easing: "linear",
        fill: "forwards",
      });
      a.onfinish = done;
      a.oncancel = done;
    };

    /** MO-FO-2: the glow takes `el`'s box, gliding from where it was when it was showing. */
    const light = (r: Region, el: HTMLElement) => {
      const g = glow.current;
      if (!g) return;
      window.clearTimeout(fadeTimer);
      for (const a of g.getAnimations()) a.cancel();
      const from = shown && lit !== null && !g.hidden ? g.getBoundingClientRect() : null;
      const b = el.getBoundingClientRect();
      const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      g.hidden = false;
      g.style.left = `${b.left}px`;
      g.style.top = `${b.top}px`;
      g.style.width = `${b.width}px`;
      g.style.height = `${b.height}px`;
      g.style.borderRadius = `${radius + 4}px`;
      g.dataset.region = r;
      g.dataset.state = "open";
      if (from && from.width > 0) flipTo(g, from, { spring: springs.glide });
      shown = el;
      lit = r;
      fadeTimer = window.setTimeout(fade, GLOW_HOLD_MS);
    };

    const enter = (r: Region, el: HTMLElement) => {
      if (r === "canvas") {
        // The canvas itself takes focus; with nothing selected, the first frame is selected so the keys have a ring.
        const v = view.getState();
        const hasElement = !!document.querySelector('[data-testid="editor-sel"]');
        if (!v.selected && !hasElement) {
          const first = doc.getState().frames[0];
          if (first) v.select(first.id);
        }
        focusCanvas();
      } else {
        const target = el.querySelector<HTMLElement>(FOCUSABLE) ?? el;
        if (target === el && !el.hasAttribute("tabindex")) el.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      light(r, el);
      announce(landingWords(r, el));
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.key === "F6" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const open = openRegions();
        const next = nextRegion(regionOf(document.activeElement), open.keys(), e.shiftKey);
        if (next) enter(next, open.get(next)!);
        return;
      }
      // The first key used inside the region lets the glow go (V3-04 › Region glow).
      if (lit && e.key !== "Shift") fade();
    };
    const onPointer = () => {
      if (lit) fade();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.clearTimeout(fadeTimer);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [view, doc]);

  return (
    <>
      <div ref={focusRing} className="ed-focus-ring" data-testid="editor-focus-ring" data-motion="snap" data-state="closed" aria-hidden="true" hidden />
      <div ref={glow} className="ed-region-glow" data-glide="focus-region" data-motion="snap" data-state="closed" aria-hidden="true" hidden />
      <div ref={polite} className="ed-sr" role="status" aria-live="polite" data-testid="editor-announce" />
      <div ref={urgent} className="ed-sr" aria-live="assertive" data-testid="editor-announce-urgent" />
    </>
  );
}
