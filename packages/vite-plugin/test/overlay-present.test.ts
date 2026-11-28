// @vitest-environment happy-dom
// Present mode (#331): the overlay takes itself out of the page and every tool is off, so a
// presented screen is just the app, clickable, with nothing that can edit code.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, OVERLAY_ATTRIBUTE, type OverlayHandle } from "../src/overlay/client.js";
import { presentForwardsKey, PROTOCOL_VERSION, type OverlayToUiMessage } from "../src/overlay/protocol.js";

const fromParent = (data: Record<string, unknown>) =>
  window.dispatchEvent(new MessageEvent("message", { data: { version: PROTOCOL_VERSION, ...data }, source: window.parent }));
const overlayEls = () => document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}]`).length;

describe("Present mode (#331)", () => {
  let overlay: OverlayHandle | undefined;
  let messages: OverlayToUiMessage[];
  beforeEach(() => {
    document.body.innerHTML = `<button id="pay" data-inspa-src="src/Pay.tsx:2:3" data-inspa-component="Pay">Pay</button>`;
    messages = [];
  });
  afterEach(() => {
    overlay?.destroy();
    overlay = undefined;
    window.history.replaceState(null, "", "/");
  });

  it("inspa:present removes every overlay element, clears the selection and ignores edit messages", () => {
    overlay = installOverlay({ post: (m) => messages.push(m), mode: true, storage: null });
    const pay = document.getElementById("pay")!;
    overlay.select(pay);
    expect(overlayEls()).toBeGreaterThan(0);
    fromParent({ type: "inspa:present", on: true });
    expect(overlayEls()).toBe(0);
    expect(overlay.selected).toBeNull();
    expect(overlay.overlayMode).toBe("off");
    fromParent({ type: "inspa:mode", on: true });
    fromParent({ type: "inspa:select-src", src: "src/Pay.tsx:2:3" });
    expect(overlay.overlayMode).toBe("off");
    expect(overlay.selected).toBeNull();
    // The app gets its own clicks; Alt+click doesn't select either.
    let clicks = 0;
    pay.addEventListener("click", () => clicks++);
    pay.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }));
    expect(clicks).toBe(1);
    expect(overlay.selected).toBeNull();
    expect(overlayEls()).toBe(0);
    // Off again: the overlay is back.
    fromParent({ type: "inspa:present", on: false });
    expect(overlayEls()).toBeGreaterThan(0);
  });

  it("starts presenting from ?__inspa_present=1, with no overlay element at all", () => {
    window.history.replaceState(null, "", "/?__inspa_present=1");
    overlay = installOverlay({ post: (m) => messages.push(m), storage: null });
    expect(overlayEls()).toBe(0);
    expect(messages.some((m) => m.type === "inspa:ready")).toBe(true);
  });

  it("forwards only Esc, ←/→ and N, never from the app's fields or with modifiers", () => {
    const k = (key: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; target: unknown }> = {}) =>
      presentForwardsKey({ key, metaKey: false, ctrlKey: false, altKey: false, ...extra });
    expect(k("Escape")).toBe(true);
    expect(k("ArrowRight")).toBe(true);
    expect(k("ArrowLeft")).toBe(true);
    expect(k("n")).toBe(true);
    expect(k(" ")).toBe(false);
    expect(k("z", { metaKey: true })).toBe(false);
    expect(k("ArrowRight", { target: { tagName: "INPUT" } })).toBe(false);
    expect(k("Escape", { target: { tagName: "INPUT" } })).toBe(true);
  });
});
