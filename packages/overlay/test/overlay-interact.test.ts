// @vitest-environment happy-dom
// #314, for the editor's OV-14 Interact mode and OV-2 handles (master doc › E06): in mode off the app's frame has the
// keyboard and the clicks, so the overlay forwards V (back to Select) and ⇧⌘S (pin this state), and turns a ⌘/Ctrl-click
// into `inspa:click` for the editor to select at that point, without the app seeing it. `position` joins the styles.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, readStyles, type OverlayHandle } from "../src/client.js";
import { forwardsKey, STYLE_PROPERTIES, type OverlayToUiMessage } from "../src/protocol.js";
import { OverlayToUiMessageSchema } from "@inspa/protocol";

const ev = (key: string, mods: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean } = {}, target?: unknown) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
  target,
});

describe("forwardsKey: Interact's keys (OV-14)", () => {
  it("forwards bare V in every mode, Interact (mode off) included", () => {
    expect(forwardsKey(ev("v"), false)).toBe(true);
    expect(forwardsKey(ev("V"), false)).toBe(true);
    expect(forwardsKey(ev("v"), true)).toBe(true);
  });
  it("leaves Shift+V, ⌘V and V typed into the app's fields alone", () => {
    expect(forwardsKey(ev("V", { shiftKey: true }), false)).toBe(false);
    expect(forwardsKey(ev("v", { metaKey: true }), false)).toBe(false);
    expect(forwardsKey(ev("v", { ctrlKey: true }), true)).toBe(false);
    expect(forwardsKey(ev("v", {}, { tagName: "INPUT" }), false)).toBe(false);
    expect(forwardsKey(ev("v", {}, { tagName: "DIV", isContentEditable: true }), false)).toBe(false);
  });
  it("forwards ⇧⌘S / Shift+Ctrl+S (pin this state, FR-10) in any mode; plain ⌘S stays the browser's", () => {
    expect(forwardsKey(ev("S", { metaKey: true, shiftKey: true }), false)).toBe(true);
    expect(forwardsKey(ev("s", { ctrlKey: true, shiftKey: true }), true)).toBe(true);
    expect(forwardsKey(ev("s", { metaKey: true }), false)).toBe(false);
    expect(forwardsKey(ev("s", { ctrlKey: true }), true)).toBe(false);
    expect(forwardsKey(ev("S", { metaKey: true, shiftKey: true }, { tagName: "TEXTAREA" }), false)).toBe(false);
  });
});

describe("overlay in a frame, mode off (Interact, OV-14)", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  let appClicks: number;
  const realParent = Object.getOwnPropertyDescriptor(window, "parent");
  const $ = (id: string) => document.getElementById(id)!;
  const press = (el: Element, mods: MouseEventInit = {}) => {
    const init = { bubbles: true, cancelable: true, clientX: 30, clientY: 40, button: 0, ...mods };
    const events = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].map((type) =>
      type.startsWith("pointer") ? new PointerEvent(type, init) : new MouseEvent(type, init),
    );
    for (const e of events) el.dispatchEvent(e);
    return events;
  };
  const clicks = () => messages.filter((m) => m.type === "inspa:click");
  const keys = () => messages.filter((m) => m.type === "inspa:key");
  const key = (k: string, init: KeyboardEventInit = {}, on: Element = $("pay")) => {
    const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
    on.dispatchEvent(e);
    return e;
  };

  beforeEach(() => {
    sessionStorage.clear();
    Object.defineProperty(window, "parent", { value: {}, configurable: true });
    document.body.innerHTML = `
      <main id="page" data-inspa-src="src/Page.tsx:10:5" data-inspa-component="Page">
        <a id="link" href="#/invoices/1" data-inspa-src="src/Page.tsx:11:7" data-inspa-component="Page">Invoice 1</a>
        <button id="pay" data-inspa-src="src/ui/Button.tsx:2:40" data-inspa-component="Button">Pay</button>
        <input id="name" data-inspa-src="src/Page.tsx:13:7" data-inspa-component="Page" />
        <p id="plain">unstamped <span id="inner">text</span></p>
      </main>`;
    // Unstamped content still sits inside the stamped page; take #plain out of it to test a click over nothing stamped.
    document.body.appendChild($("plain"));
    appClicks = 0;
    $("pay").addEventListener("click", () => appClicks++);
    $("link").addEventListener("click", () => appClicks++);
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), mode: "off" });
  });
  afterEach(() => {
    overlay.destroy();
    if (realParent) Object.defineProperty(window, "parent", realParent);
    else delete (window as { parent?: unknown }).parent;
  });

  it("a plain click reaches the app, and nothing is posted", () => {
    const events = press($("pay"));
    expect(appClicks).toBe(1);
    expect(events.some((e) => e.defaultPrevented)).toBe(false);
    expect(clicks()).toHaveLength(0);
    expect(overlay.selected).toBeNull();
  });

  it("⌘-click is kept from the app and posted once as inspa:click, with the point and the element under it", () => {
    const events = press($("pay"), { metaKey: true });
    expect(appClicks).toBe(0);
    expect(events.every((e) => e.defaultPrevented)).toBe(true);
    expect(clicks()).toEqual([
      { type: "inspa:click", version: 1, x: 30, y: 40, meta: true, ctrl: false, shift: false, src: "src/ui/Button.tsx:2:40", label: "<Button>" },
    ]);
    // The editor draws the selection; the overlay's own stays empty in mode off.
    expect(overlay.selected).toBeNull();
    expect(OverlayToUiMessageSchema.safeParse(clicks()[0]).success).toBe(true);
  });

  it("Ctrl+Shift-click on a link: the link doesn't open, the editor hears ctrl and shift", () => {
    const events = press($("link"), { ctrlKey: true, shiftKey: true });
    expect(appClicks).toBe(0);
    expect(events.at(-1)!.defaultPrevented).toBe(true);
    expect(clicks()).toHaveLength(1);
    expect(clicks()[0]).toMatchObject({ meta: false, ctrl: true, shift: true, src: "src/Page.tsx:11:7", label: "<Page>" });
  });

  it("over unstamped content it still keeps the click and says so with null", () => {
    press($("inner"), { metaKey: true });
    expect(clicks()).toHaveLength(1);
    expect(clicks()[0]).toMatchObject({ src: null, label: null });
  });

  it("leaves ⌘ with another button, and ⌥⌘-click, to the app's (and the overlay's) usual handling", () => {
    const right = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, ctrlKey: true });
    $("pay").dispatchEvent(right);
    expect(right.defaultPrevented).toBe(false);
    const middle = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1, metaKey: true });
    $("pay").dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(false);
    press($("pay"), { metaKey: true, altKey: true });
    expect(clicks()).toHaveLength(0);
  });

  it("does nothing in a select mode: there a click already selects in the overlay", () => {
    overlay.setMode(true);
    press($("pay"), { metaKey: true });
    expect(clicks()).toHaveLength(0);
  });

  it("V and ⇧⌘S go to the editor; plain letters, and V typed into a field, stay with the app", () => {
    const v = key("v");
    expect(v.defaultPrevented).toBe(true);
    expect(keys().at(-1)).toMatchObject({ key: "v", meta: false, shift: false });
    const pin = key("S", { metaKey: true, shiftKey: true });
    expect(pin.defaultPrevented).toBe(true);
    expect(keys().at(-1)).toMatchObject({ key: "S", meta: true, shift: true });
    const before = keys().length;
    expect(key("a").defaultPrevented).toBe(false);
    expect(key("1").defaultPrevented).toBe(false); // viewport presets stay select-mode only
    expect(key("v", {}, $("name")).defaultPrevented).toBe(false);
    expect(keys()).toHaveLength(before);
  });
});

describe("OV-2: the styles carry position", () => {
  it("lists position beside display, and readStyles reports it", () => {
    expect(STYLE_PROPERTIES).toContain("position");
    expect(STYLE_PROPERTIES.indexOf("position")).toBe(STYLE_PROPERTIES.indexOf("display") + 1);
    document.body.innerHTML = `<div id="box" style="position: absolute; display: flex"></div>`;
    const styles = readStyles(document.getElementById("box")!);
    expect(styles?.position).toBe("absolute");
    expect(styles?.display).toBe("flex");
  });
});
