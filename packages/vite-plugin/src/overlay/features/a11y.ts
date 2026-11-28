/**
 * Accessibility (#281): `inspa:a11y` carries the primary selection's accessibility facts
 * (../a11y.ts; client.ts posts it just before each `inspa:computed-style`, `inspa:get-a11y`
 * asks again), and `inspa:focus-order` numbers the page's focusable elements in tab order.
 *
 * client.ts calls `render` at the end of every overlay frame.
 */
import { readA11yFacts, tabOrder } from "../a11y.js";
import { FOCUS_ACCENT, MAX_FOCUS_BADGES, OVERLAY_ATTRIBUTE, SRC_ATTRIBUTE, USAGE_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { MessageHandlers } from "../features.js";
import { PROTOCOL_VERSION } from "../protocol.js";

export type A11y = ReturnType<typeof installA11y>;

export function installA11y(ctx: OverlayContext) {
  const { win, doc, layer, post } = ctx;
  // ── Focus order (#281): a numbered badge on every focusable element, in tab order ──
  let focusOrderOn = false;
  const focusBadges: HTMLDivElement[] = [];
  function renderFocusOrder() {
    const els = focusOrderOn ? tabOrder(doc, win).slice(0, MAX_FOCUS_BADGES) : [];
    while (focusBadges.length < els.length) {
      const b = doc.createElement("div");
      b.setAttribute(OVERLAY_ATTRIBUTE, "focus-order");
      b.style.cssText = `position:absolute;display:none;pointer-events:none;box-sizing:border-box;min-width:18px;height:18px;padding:0 4px;border-radius:9px;background:${FOCUS_ACCENT};color:#fff;font:600 11px/18px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;text-align:center;box-shadow:0 0 0 1.5px #fff;`;
      layer.appendChild(b);
      focusBadges.push(b);
    }
    focusBadges.forEach((b, i) => {
      const el = els[i];
      if (!el) {
        b.style.display = "none";
        return;
      }
      const r = el.getBoundingClientRect();
      b.textContent = String(i + 1);
      b.title = el.tagName.toLowerCase();
      b.style.display = "block";
      b.style.left = `${Math.max(0, r.left - 6)}px`;
      b.style.top = `${Math.max(0, r.top - 6)}px`;
    });
  }
  function setFocusOrder(on: boolean) {
    focusOrderOn = on;
    renderFocusOrder();
  }

  /** Accessibility facts (#281) of the primary selection. */
  function postA11y(el: Element) {
    try {
      const usage = el.getAttribute(USAGE_ATTRIBUTE);
      post({
        type: "inspa:a11y",
        version: PROTOCOL_VERSION,
        src: el.getAttribute(SRC_ATTRIBUTE) ?? "",
        ...(usage ? { usage } : {}),
        facts: readA11yFacts(el, win),
      });
    } catch {
      // getComputedStyle unavailable: the Accessibility section just shows nothing.
    }
  }

  const onMessage: MessageHandlers = {
    "inspa:get-a11y": () => {
      const selected = ctx.selected;
      if (selected && selected.isConnected) postA11y(selected);
    },
    "inspa:focus-order": (data) => setFocusOrder(data.on === true),
  };

  return {
    onMessage,
    /** Post `inspa:a11y` for `el`. */
    post: postA11y,
    get focusOrderOn(): boolean {
      return focusOrderOn;
    },
    setFocusOrder,
    render() {
      if (focusOrderOn) renderFocusOrder();
    },
  };
}
