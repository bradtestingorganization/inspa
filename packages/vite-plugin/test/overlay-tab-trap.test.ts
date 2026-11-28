// @vitest-environment happy-dom
// #1037: in a select mode the overlay forwards Tab / Shift+Tab to the UI (tree navigation, #504)
// only while something is selected. With nothing selected the browser keeps them, so focus can
// leave the canvas (WCAG 2.1.2 No Keyboard Trap); Esc clears the selection, then Tab leaves.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { forwardsKey, type OverlayToUiMessage } from "../src/overlay/protocol.js";

const ev = (key: string, shiftKey = false) => ({ key, shiftKey, metaKey: false, ctrlKey: false, altKey: false });

describe("forwardsKey: Tab needs a selection (#1037)", () => {
  it("forwards Tab / Shift+Tab in a select mode only with a selection", () => {
    expect(forwardsKey(ev("Tab"), true, true)).toBe(true);
    expect(forwardsKey(ev("Tab", true), true, true)).toBe(true);
    expect(forwardsKey(ev("Tab"), true, false)).toBe(false);
    expect(forwardsKey(ev("Tab", true), true, false)).toBe(false);
    expect(forwardsKey(ev("Tab"), false, true)).toBe(false);
  });
  it("leaves the other keys alone", () => {
    expect(forwardsKey(ev("Enter"), true, false)).toBe(true);
    expect(forwardsKey(ev("\\"), true, false)).toBe(true);
    expect(forwardsKey(ev("?"), true, false)).toBe(true);
  });
});

describe("overlay in a frame: Tab with and without a selection (#1037)", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  const realParent = Object.getOwnPropertyDescriptor(window, "parent");
  const $ = (id: string) => document.getElementById(id)!;
  const tab = (shiftKey = false) => {
    const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
    $("b").dispatchEvent(e);
    return e;
  };
  const keys = () => messages.filter((m) => m.type === "inspa:key");

  beforeEach(() => {
    sessionStorage.clear();
    // Framed: the overlay only forwards keys when it has a parent window to forward them to.
    Object.defineProperty(window, "parent", { value: {}, configurable: true });
    document.body.innerHTML = `
      <main id="page" data-inspa-src="src/Page.tsx:10:5" data-inspa-component="Page">
        <button id="a" data-inspa-src="src/Page.tsx:12:7" data-inspa-component="Page">Save</button>
        <button id="b" data-inspa-src="src/Page.tsx:13:7" data-inspa-component="Page">Cancel</button>
      </main>`;
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), mode: "edit" });
  });
  afterEach(() => {
    overlay.destroy();
    if (realParent) Object.defineProperty(window, "parent", realParent);
    else delete (window as { parent?: unknown }).parent;
  });

  it("nothing selected: Tab and Shift+Tab stay with the browser", () => {
    expect(tab().defaultPrevented).toBe(false);
    expect(tab(true).defaultPrevented).toBe(false);
    expect(keys()).toHaveLength(0);
  });

  it("with a selection Tab moves the selection; Esc clears it and Tab is the browser's again", () => {
    overlay.select($("a"));
    expect(tab().defaultPrevented).toBe(true);
    expect(keys().at(-1)).toMatchObject({ key: "Tab", shift: false });
    expect(tab(true).defaultPrevented).toBe(true);
    expect(keys().at(-1)).toMatchObject({ key: "Tab", shift: true });

    $("b").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(overlay.selected).toBeNull();
    const before = keys().length;
    expect(tab(true).defaultPrevented).toBe(false);
    expect(keys()).toHaveLength(before);
  });
});
