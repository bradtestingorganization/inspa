/**
 * SF-5 tooltips (master doc › Canvas screens › V3-11 Surfaces): one tooltip element for the whole editor. A control
 * opts in with `tip(name, key)` (data-tip, data-tip-key). Resting on it for 300 ms shows its name and key in the
 * kit's `.v-tip`; keyboard focus shows it at once. Within 600 ms of one hiding, the next shows at once and the SAME
 * element glides to it on snap while its text crossfades (MO-SF-6): a hidden tooltip stays mounted, faded and inert,
 * for that warm window (`editor-tooltip-leaving`), so there is never a second one. It sits on the side the pointer
 * isn't coming from, takes no input, and goes away on a press, a key (Esc among them), a scroll or leaving the window.
 * It is not a surface in the stack: Esc still closes the top surface (the key only hides the tooltip on its way past).
 */
import { dur, prefersReducedMotion, springLinear, springs } from "@inspa/kit/motion";
import { keyText } from "../keyText.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { parseSide, placeTip, TIP_WARM, tipDelay } from "./tips.js";

const isOpen = (el: HTMLElement) => el.getAttribute("aria-expanded") === "true";
const SNAP = springLinear(springs.snap);

interface Shown {
  anchor: HTMLElement;
  name: string;
  keys: string | null;
  instant: boolean;
  /** Hidden, but kept for the warm window so the next tooltip can glide out of it. */
  leaving?: boolean;
}

export function Tooltips() {
  const [shown, setShown] = useState<Shown | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  /** Where the element last sat, for the glide to the next control. */
  const last = useRef<{ left: number; top: number } | null>(null);

  useEffect(() => {
    let timer = 0;
    let gone = 0;
    let current: HTMLElement | null = null;
    let visible = false;
    let lastHidAt: number | null = null;

    const hide = () => {
      window.clearTimeout(timer);
      if (visible) {
        lastHidAt = performance.now();
        // Faded and kept for the warm window, so the next one is this same element gliding (MO-SF-6).
        setShown((s) => (s ? { ...s, leaving: true } : null));
        window.clearTimeout(gone);
        gone = window.setTimeout(() => setShown((s) => (s?.leaving ? null : s)), TIP_WARM);
      }
      visible = false;
      current = null;
    };
    const showOn = (el: HTMLElement, keyboard: boolean) => {
      const name = el.getAttribute("data-tip");
      if (!name) return;
      current = el;
      const delay = tipDelay(performance.now(), lastHidAt, keyboard);
      const show = () => {
        if (current !== el || !el.isConnected || isOpen(el)) return;
        visible = true;
        window.clearTimeout(gone);
        setShown({ anchor: el, name, keys: el.getAttribute("data-tip-key"), instant: delay === 0 });
      };
      if (delay === 0) show();
      else timer = window.setTimeout(show, delay);
    };
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const hit = (e.target as Element | null)?.closest?.<HTMLElement>("[data-tip]") ?? null;
      // A control whose popover or menu is open says nothing: its tooltip would sit on what it opened.
      const el = hit && isOpen(hit) ? null : hit;
      if (el === current) return;
      if (current) hide();
      if (el) showOn(el, false);
    };
    const onOut = (e: PointerEvent) => {
      if (!current) return;
      const to = e.relatedTarget as Node | null;
      if (to && current.contains(to)) return;
      hide();
    };
    // Keyboard focus (V3-11 › Keys: "shows on keyboard focus at once").
    const onFocusIn = (e: FocusEvent) => {
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (!el?.hasAttribute("data-tip") || !el.matches(":focus-visible") || isOpen(el) || el === current) return;
      if (current) hide();
      showOn(el, true);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (current && e.target === current) hide();
    };
    // A press, a key or a scroll means the person moved on: no tooltip at all, and no instant one next.
    const reset = () => {
      window.clearTimeout(timer);
      window.clearTimeout(gone);
      visible = false;
      current = null;
      lastHidAt = null;
      setShown(null);
    };
    // Only a scroll that moves the control hides its tooltip (a list scrolling elsewhere doesn't).
    const onScroll = (e: Event) => {
      if (current && e.target instanceof Node && e.target.contains(current)) reset();
    };
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("pointerdown", reset, true);
    document.addEventListener("keydown", reset, true);
    document.addEventListener("wheel", reset, { capture: true, passive: true });
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", reset);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(gone);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("pointerdown", reset, true);
      document.removeEventListener("keydown", reset, true);
      document.removeEventListener("wheel", reset, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", reset);
    };
  }, []);

  // Placed once its size is known, before paint. The first one fades in from the kit's starting pose; the next one in
  // the warm window glides from where the element was (snap) with its text crossfading; reduced motion jumps.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !shown) {
      last.current = null;
      return;
    }
    if (shown.leaving) return;
    const at = placeTip(
      shown.anchor.getBoundingClientRect(),
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      parseSide(shown.anchor.getAttribute("data-tip-side")),
    );
    const left = Math.round(at.left);
    const top = Math.round(at.top);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.dataset.side = at.side;
    const from = last.current;
    last.current = { left, top };
    if (shown.instant) {
      if (from && typeof el.animate === "function" && !prefersReducedMotion() && (from.left !== left || from.top !== top)) {
        el.animate([{ transform: `translate(${from.left - left}px, ${from.top - top}px)` }, { transform: "none" }], { duration: dur.snap, easing: SNAP });
        for (const c of el.children) c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur.fade, easing: "linear" });
      }
      return;
    }
    el.setAttribute("data-starting-style", "");
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => el.removeAttribute("data-starting-style"));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [shown]);

  if (!shown) return null;
  return (
    <div
      ref={ref}
      className="v-tip ed-tip"
      role="tooltip"
      data-testid={shown.leaving ? "editor-tooltip-leaving" : "editor-tooltip"}
      data-surface="tooltip"
      data-state={shown.leaving ? "closing" : "open"}
      data-motion={shown.instant ? "snap" : "fade"}
      data-instant={shown.instant ? "" : undefined}
      data-leaving={shown.leaving ? "" : undefined}
      aria-hidden={shown.leaving ? true : undefined}
      style={{ left: -9999, top: -9999 }}
    >
      <span key={shown.name}>{keyText(shown.name)}</span>
      {shown.keys ? <kbd key={shown.keys}>{keyText(shown.keys)}</kbd> : null}
    </div>
  );
}
