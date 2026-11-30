/**
 * SF-5 tooltips (master doc › E12 Surfaces): one tooltip for the whole editor. A control opts in with `tip(name, key)`
 * (data-tip, data-tip-key); resting on it for 500 ms shows its name and key in the kit's `.v-tip`, and while moving
 * along a toolbar the next one shows at once (tips.ts). It sits on the side the pointer isn't coming from, takes no
 * input, and goes away on a press, a key, a scroll or leaving the window. It is not a surface in the stack: Esc still
 * closes the top surface (the key only hides the tooltip on its way past).
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { parseSide, placeTip, tipDelay } from "./tips.js";

const isOpen = (el: HTMLElement) => el.getAttribute("aria-expanded") === "true";

interface Shown {
  anchor: HTMLElement;
  name: string;
  keys: string | null;
  instant: boolean;
}

export function Tooltips() {
  const [shown, setShown] = useState<Shown | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer = 0;
    let current: HTMLElement | null = null;
    let visible = false;
    let lastHidAt: number | null = null;

    const hide = () => {
      window.clearTimeout(timer);
      if (visible) lastHidAt = performance.now();
      visible = false;
      current = null;
      setShown(null);
    };
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const hit = (e.target as Element | null)?.closest?.<HTMLElement>("[data-tip]") ?? null;
      // A control whose popover or menu is open says nothing: its tooltip would sit on what it opened.
      const el = hit && isOpen(hit) ? null : hit;
      if (el === current) return;
      if (current) hide();
      if (!el) return;
      const name = el.getAttribute("data-tip");
      if (!name) return;
      current = el;
      const delay = tipDelay(performance.now(), lastHidAt);
      const show = () => {
        if (current !== el || !el.isConnected || isOpen(el)) return;
        visible = true;
        setShown({ anchor: el, name, keys: el.getAttribute("data-tip-key"), instant: delay === 0 });
      };
      if (delay === 0) show();
      else timer = window.setTimeout(show, delay);
    };
    const onOut = (e: PointerEvent) => {
      if (!current) return;
      const to = e.relatedTarget as Node | null;
      if (to && current.contains(to)) return;
      hide();
    };
    // A press, a key or a scroll means the person moved on: no tooltip, and no instant one next (the toolbar walk ended).
    const reset = () => {
      hide();
      lastHidAt = null;
    };
    // Only a scroll that moves the control hides its tooltip (a list scrolling elsewhere doesn't).
    const onScroll = (e: Event) => {
      if (current && e.target instanceof Node && e.target.contains(current)) reset();
    };
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerout", onOut);
    document.addEventListener("pointerdown", reset, true);
    document.addEventListener("keydown", reset, true);
    document.addEventListener("wheel", reset, { capture: true, passive: true });
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", reset);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("pointerdown", reset, true);
      document.removeEventListener("keydown", reset, true);
      document.removeEventListener("wheel", reset, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", reset);
    };
  }, []);

  // Placed once its size is known, before paint; it fades in from the kit's starting pose unless it is instant.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !shown) return;
    const at = placeTip(
      shown.anchor.getBoundingClientRect(),
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      parseSide(shown.anchor.getAttribute("data-tip-side")),
    );
    el.style.left = `${Math.round(at.left)}px`;
    el.style.top = `${Math.round(at.top)}px`;
    el.dataset.side = at.side;
    if (shown.instant) return;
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
      data-testid="editor-tooltip"
      data-instant={shown.instant ? "" : undefined}
      style={{ left: -9999, top: -9999 }}
    >
      {shown.name}
      {shown.keys ? <kbd>{shown.keys}</kbd> : null}
    </div>
  );
}
