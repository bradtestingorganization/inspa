/**
 * The eyedropper's fallback (master doc › E09 Inspector, Colour › Pick): where the browser has no `EyeDropper`, the
 * frame's own overlay picks (`inspa:eyedropper`, #382): the frame takes the pointer (Interact), outlines the element
 * under it and answers a click with that element's computed colours. Resolves with the colour as `#rrggbb`, or null
 * when Esc, a click off any element, or the time ran out.
 */
import { PROTOCOL_VERSION } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { createBridge, frameOrigin } from "./bridge.js";
import type { OverlayStore } from "./selection.js";

/** `rgb(…)` / `rgba(…)` as `#rrggbb`; null for a transparent or unreadable colour. */
export function hexOf(css: string): string | null {
  const m = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]+([\d.]+%?))?\s*\)$/.exec(css.trim());
  if (!m || (m[4] !== undefined && parseFloat(m[4]) === 0)) return null;
  return `#${[m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}`;
}

export function pickColourFromFrame(frame: Frame, store: OverlayStore | null, prefer: "background" | "text", timeoutMs = 60_000): Promise<string | null> {
  const origin = frame.src ? frameOrigin(frame.src, location.href) : null;
  if (!origin) return Promise.resolve(null);
  const iframe = () => {
    for (const f of document.querySelectorAll<HTMLElement>("[data-frame]")) {
      const win = f.dataset.frame === frame.id ? f.querySelector("iframe")?.contentWindow : null;
      if (win) return win;
    }
    return null;
  };
  const b = createBridge(window, iframe, origin);
  store?.getState().setInteract(true);
  return new Promise((resolve) => {
    let off = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined; // eslint-disable-line prefer-const -- read by done() before it is set
    const done = (v: string | null) => {
      clearTimeout(timer);
      off();
      b.post({ type: "inspa:eyedropper", version: PROTOCOL_VERSION, on: false });
      b.close();
      store?.getState().setInteract(false);
      resolve(v);
    };
    off = b.onMessage((m) => {
      if (m.type !== "inspa:eyedropper-sample" || m.event === "hover") return;
      const s = m.event === "pick" ? m.sample : null;
      done(s ? (hexOf(prefer === "text" ? s.text : s.background) ?? hexOf(s.text) ?? hexOf(s.background)) : null);
    });
    timer = setTimeout(() => done(null), timeoutMs);
    b.post({ type: "inspa:hello", version: PROTOCOL_VERSION });
    b.post({ type: "inspa:eyedropper", version: PROTOCOL_VERSION, on: true });
  });
}
