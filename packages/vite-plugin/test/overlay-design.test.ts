// @vitest-environment happy-dom
// Design mode in the overlay (#190): handles on the selection, drags that
// preview inline and post inspa:style-preview / inspa:reorder-preview.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, readSpacingScale, OVERLAY_ATTRIBUTE, type OverlayHandle } from "../src/overlay/client.js";
import type { OverlayToUiMessage, ReorderPreviewMessage, StylePreviewMessage } from "../src/overlay/protocol.js";

/** happy-dom does no layout: give elements fixed boxes. */
function setRect(el: Element, x: number, y: number, width: number, height: number) {
  el.getBoundingClientRect = () =>
    ({ x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;
}

function mouse(target: EventTarget, type: string, init: MouseEventInit = {}) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init });
  target.dispatchEvent(e);
  return e;
}

/** Press at (x, y) on `target`, move to (x2, y2), release: a real drag's event sequence. */
function dragFrom(target: Element, x: number, y: number, x2: number, y2: number, mods: MouseEventInit = {}) {
  // Like Chrome after the overlay cancels pointerdown: pointermove only, no mousedown/mousemove.
  mouse(target, "pointerdown", { clientX: x, clientY: y });
  mouse(target, "pointermove", { clientX: (x + x2) / 2, clientY: (y + y2) / 2, buttons: 1, ...mods });
  mouse(target, "pointermove", { clientX: x2, clientY: y2, buttons: 1, ...mods });
  mouse(target, "pointerup", { clientX: x2, clientY: y2 });
  mouse(target, "mouseup", { clientX: x2, clientY: y2 });
  return mouse(target, "click", { clientX: x2, clientY: y2 });
}

const fromParent = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));

describe("design mode (#190)", () => {
  let overlay: OverlayHandle;
  let messages: OverlayToUiMessage[];
  const $ = (id: string) => document.getElementById(id)! as HTMLElement;

  beforeEach(() => {
    document.head.innerHTML = `<style>:root { --space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px; --space-5: 24px; --color-x: red; }</style>`;
    document.body.innerHTML = `
      <div id="bar" style="display:flex" data-inspa-src="src/Page.tsx:30:9" data-inspa-component="Page">
        <button id="a" style="padding: 8px 16px" data-inspa-src="src/ui/Button.tsx:9:10" data-inspa-component="Button" data-inspa-usage="src/Page.tsx:31:11">Export</button>
        <button id="b" data-inspa-src="src/ui/Button.tsx:9:10" data-inspa-component="Button" data-inspa-usage="src/Page.tsx:32:11">New invoice</button>
        <span id="c" data-inspa-src="src/Page.tsx:33:11" data-inspa-component="Page">Hint</span>
      </div>`;
    setRect($("bar"), 0, 0, 600, 40);
    setRect($("a"), 100, 0, 100, 40);
    setRect($("b"), 220, 0, 120, 40);
    setRect($("c"), 360, 0, 80, 40);
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), mode: "design", storage: null });
  });
  afterEach(() => overlay.destroy());

  const previews = () => messages.filter((m): m is StylePreviewMessage => m.type === "inspa:style-preview");
  const reorders = () => messages.filter((m): m is ReorderPreviewMessage => m.type === "inspa:reorder-preview");

  it("reads the --space-* scale from the app's stylesheets", () => {
    expect(readSpacingScale(window).map((t) => t.name)).toEqual(["--space-1", "--space-2", "--space-3", "--space-4", "--space-5"]);
  });

  it("shows handles only on the selection, only in design mode", async () => {
    const visible = () =>
      [...document.querySelectorAll<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="handle"]`)].filter((k) => k.style.display === "block").length;
    expect(visible()).toBe(0);
    mouse($("a"), "click", { clientX: 150, clientY: 20 });
    expect(overlay.selected).toBe($("a"));
    // Poll for the handles instead of sleeping a fixed frame (#539).
    await vi.waitFor(() => expect(visible()).toBe(16), { timeout: 5000, interval: 10 });
    overlay.setMode("edit");
    await vi.waitFor(() => expect(visible()).toBe(0), { timeout: 5000, interval: 10 });
  });

  it("dragging the padding-left knob snaps to a token, previews inline, and posts style-preview", () => {
    mouse($("a"), "click", { clientX: 150, clientY: 20 });
    // padding-left is 16px: its knob is centred at x = 100 + 8, y = 20. Drag 7px inward → 23px → --space-5.
    const click = dragFrom(document.documentElement, 108, 20, 115, 20);
    expect(previews()).toEqual([
      {
        type: "inspa:style-preview",
        version: 1,
        src: "src/ui/Button.tsx:9:10",
        usage: "src/Page.tsx:31:11",
        component: "Button",
        tag: "button",
        changes: [{ prop: "padding-left", value: "var(--space-5)", token: "--space-5" }],
      },
    ]);
    expect($("a").style.getPropertyValue("padding-left")).toBe("var(--space-5)");
    expect(click.defaultPrevented).toBe(true); // the click after a drag doesn't reach the app
    expect(overlay.selected).toBe($("a"));
    // The drag label showed token + px while dragging.
    expect(document.querySelector(`[${OVERLAY_ATTRIBUTE}="drag-label"]`)!.textContent).toBe("padding-left · --space-5 · 24px");
  });

  it("Alt changes all sides; Shift drops snapping and marks it off-system", () => {
    mouse($("a"), "click", { clientX: 150, clientY: 20 });
    dragFrom(document.documentElement, 108, 20, 115, 20, { altKey: true });
    expect(previews().at(-1)!.changes).toEqual([{ prop: "padding", value: "var(--space-5)", token: "--space-5" }]);
    // Now 24px on every side; 5px further in with Shift → 29px, off the scale.
    dragFrom(document.documentElement, 112, 20, 117, 20, { shiftKey: true });
    expect(previews().at(-1)!.changes[0]).toMatchObject({ prop: "padding-left", value: "29px", offSystem: true });
  });

  it("resizing from the right edge posts a width change on the base grid", () => {
    mouse($("a"), "click", { clientX: 150, clientY: 20 });
    // Right edge strip at x = 200, away from the padding-right knob (y = 30).
    dragFrom(document.documentElement, 200, 32, 241, 32);
    expect(previews().at(-1)!.changes).toEqual([{ prop: "width", value: "140px" }]);
    expect($("a").style.width).toBe("140px");
  });

  it("Esc during a drag puts the element back and posts nothing", () => {
    mouse($("a"), "click", { clientX: 150, clientY: 20 });
    mouse(document.documentElement, "mousedown", { clientX: 108, clientY: 20 });
    mouse(document.documentElement, "mousemove", { clientX: 130, clientY: 20, buttons: 1 });
    expect($("a").style.getPropertyValue("padding-left")).not.toBe("");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    mouse(document.documentElement, "mouseup", { clientX: 130, clientY: 20 });
    expect(previews()).toEqual([]);
    expect($("a").getAttribute("style")).toBe("padding: 8px 16px;");
  });

  it("dragging the element among flex siblings posts reorder-preview and previews with CSS order", () => {
    mouse($("b"), "click", { clientX: 280, clientY: 20 });
    // Drag "New invoice" to the left of "Export".
    dragFrom($("b"), 280, 20, 110, 20);
    expect(reorders()).toEqual([
      {
        type: "inspa:reorder-preview",
        version: 1,
        src: "src/ui/Button.tsx:9:10",
        usage: "src/Page.tsx:32:11",
        component: "Button",
        tag: "button",
        beforeSrc: "src/Page.tsx:31:11",
        siblingComponent: "Button",
        via: "drag",
      },
    ]);
    expect([$("a").style.order, $("b").style.order, $("c").style.order]).toEqual(["1", "0", "2"]);
    expect(overlay.selected).toBe($("b"));
  });

  it("dropping last says afterSrc", () => {
    mouse($("a"), "click", { clientX: 150, clientY: 20 });
    dragFrom($("a"), 150, 20, 500, 20);
    expect(reorders().at(-1)).toMatchObject({ afterSrc: "src/Page.tsx:33:11" });
  });

  it("a press without movement is still a click, and inspa:discard-preview restores inline styles", () => {
    mouse($("b"), "click", { clientX: 280, clientY: 20 });
    dragFrom($("b"), 280, 20, 110, 20);
    mouse($("a"), "click", { clientX: 150, clientY: 20 });
    dragFrom(document.documentElement, 108, 20, 115, 20);
    expect(overlay.selected).toBe($("a"));
    fromParent({ type: "inspa:discard-preview", version: 1 });
    expect($("a").getAttribute("style")).toBe("padding: 8px 16px;");
    expect($("b").style.order).toBe("");
    expect($("c").getAttribute("style") ?? "").toBe("");
  });

  it("#340: inspa:clear-order drops only the order previews", () => {
    mouse($("b"), "click", { clientX: 280, clientY: 20 });
    dragFrom($("b"), 280, 20, 110, 20);
    expect($("b").style.order).toBe("0");
    fromParent({ type: "inspa:clear-order", version: 1 });
    expect([$("a").style.order, $("b").style.order, $("c").style.order]).toEqual(["", "", ""]);
    expect($("a").style.padding).toBe("8px 16px");
  });

  it("#340: Ctrl/⌘+Alt+↑/↓ moves the selection among its siblings (edit mode too)", () => {
    overlay.setMode("edit");
    mouse($("a"), "click", { clientX: 150, clientY: 20 });
    const key = (key: string, init: KeyboardEventInit) =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true, ...init }));
    key("ArrowDown", { ctrlKey: true });
    expect(reorders()).toEqual([
      expect.objectContaining({ usage: "src/Page.tsx:31:11", afterSrc: "src/Page.tsx:32:11", via: "key", siblingComponent: "Button" }),
    ]);
    // Previewed: Export now after New invoice.
    expect([$("a").style.order, $("b").style.order]).toEqual(["1", "0"]);
    // Nothing above the first one; the selection didn't change (plain Alt+↑ would select the parent).
    fromParent({ type: "inspa:clear-order", version: 1 });
    key("ArrowUp", { metaKey: true });
    expect(reorders()).toHaveLength(1);
    expect(overlay.selected).toBe($("a"));
    // The UI can ask for the same when it has focus.
    fromParent({ type: "inspa:move-selection", version: 1, dir: 1 });
    expect(reorders()).toHaveLength(2);
  });

  it("#340: list items (same source line) post list: true and aren't previewed", () => {
    document.body.innerHTML = `
      <ul id="ul" style="display:flex" data-inspa-src="src/L.tsx:2:3" data-inspa-component="L">
        <li id="x" data-inspa-src="src/L.tsx:4:7" data-inspa-component="L">One</li>
        <li id="y" data-inspa-src="src/L.tsx:4:7" data-inspa-component="L">Two</li>
      </ul>`;
    setRect($("ul"), 0, 0, 400, 40);
    setRect($("x"), 0, 0, 100, 40);
    setRect($("y"), 120, 0, 100, 40);
    mouse($("y"), "click", { clientX: 170, clientY: 20 });
    mouse($("y"), "pointerdown", { clientX: 170, clientY: 20 });
    mouse($("y"), "pointermove", { clientX: 100, clientY: 20, buttons: 1 });
    mouse($("y"), "pointermove", { clientX: 10, clientY: 20, buttons: 1 });
    expect(document.querySelector(`[${OVERLAY_ATTRIBUTE}="drag-label"]`)!.textContent).toBe("from a list: reorder the data instead?");
    mouse($("y"), "pointerup", { clientX: 10, clientY: 20 });
    mouse($("y"), "mouseup", { clientX: 10, clientY: 20 });
    expect(reorders().at(-1)).toMatchObject({ src: "src/L.tsx:4:7", beforeSrc: "src/L.tsx:4:7", list: true, via: "drag" });
    expect([$("x").style.order, $("y").style.order]).toEqual(["", ""]);
  });

  it("no handles or drags in edit mode", () => {
    overlay.setMode("edit");
    mouse($("a"), "click", { clientX: 150, clientY: 20 });
    dragFrom(document.documentElement, 108, 20, 115, 20);
    dragFrom($("a"), 150, 20, 500, 20);
    expect(previews()).toEqual([]);
    expect(reorders()).toEqual([]);
  });
});
