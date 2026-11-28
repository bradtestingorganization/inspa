// @vitest-environment happy-dom
// Peek before (#1369): `b` is forwarded to the UI on press and on release, and `inspa:view`
// carries the primary selection's box in the viewport, so the UI can crop the peek to it.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { forwardsKey, isPeekKey, type OverlayToUiMessage, type ViewMessage } from "../src/overlay/protocol.js";

const PAGE = `
  <main id="page" data-inspa-src="src/Page.tsx:10:5" data-inspa-component="Page">
    <button id="a" data-inspa-src="src/Page.tsx:12:7" data-inspa-component="Page">Export</button>
    <input id="field" />
  </main>`;

describe("peek before in the overlay (#1369)", () => {
  let messages: { msg: OverlayToUiMessage; origin?: string }[];
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const send = (data: unknown, origin = "http://localhost:4400") =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin }));
  const keys = () => messages.map((m) => m.msg).filter((m) => m.type === "inspa:key");
  const press = (type: "keydown" | "keyup", key: string, target: HTMLElement = document.body, init: KeyboardEventInit = {}) =>
    target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init }));

  beforeEach(() => {
    document.body.innerHTML = PAGE;
    messages = [];
    // The overlay only forwards keys when it is framed: give it a parent that is not itself.
    Object.defineProperty(window, "parent", { configurable: true, value: {} });
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, ...(origin ? { origin } : {}) }), mode: "edit", settleMs: 5 });
  });
  afterEach(() => {
    overlay.destroy();
    Object.defineProperty(window, "parent", { configurable: true, value: window });
  });

  it("\\ is a peek key only bare (Ink v8: hold \\ to peek), and is forwarded only while selecting", () => {
    const k = (key: string, over = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });
    expect(isPeekKey(k("\\"))).toBe(true);
    expect(isPeekKey(k("b"))).toBe(false);
    expect(isPeekKey(k("\\", { metaKey: true }))).toBe(false);
    expect(isPeekKey(k("\\", { shiftKey: true }))).toBe(false);
    expect(isPeekKey(k("n"))).toBe(false);
    expect(forwardsKey(k("\\"), true)).toBe(true);
    expect(forwardsKey(k("\\"), false)).toBe(false);
    expect(forwardsKey({ ...k("\\"), target: { tagName: "INPUT" } }, true)).toBe(false);
  });

  it("forwards \\ on press and on release, and nothing while typing in the app's own field", () => {
    press("keydown", "\\");
    expect(keys()).toEqual([{ type: "inspa:key", version: 1, key: "\\", meta: false, ctrl: false, shift: false, alt: false }]);
    press("keyup", "\\");
    expect(keys().at(-1)).toEqual({ type: "inspa:key", version: 1, key: "\\", meta: false, ctrl: false, shift: false, alt: false, up: true });
    // Other keys are not sent on release.
    press("keyup", "n");
    expect(keys()).toHaveLength(2);
    press("keydown", "\\", $("field"));
    press("keyup", "\\", $("field"));
    expect(keys()).toHaveLength(2);
  });

  it("inspa:view carries the selection's box in the viewport", () => {
    send({ type: "inspa:get-view" });
    const first = messages.at(-1)!.msg as ViewMessage;
    expect(first.type).toBe("inspa:view");
    expect(first.selected).toBeUndefined();

    $("a").getBoundingClientRect = () => ({ left: 100, top: 60, right: 300, bottom: 100, width: 200, height: 40, x: 100, y: 60, toJSON: () => ({}) });
    $("a").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(overlay.selected).toBe($("a"));
    send({ type: "inspa:get-view" });
    const view = messages.at(-1)!;
    expect(view.msg).toMatchObject({ type: "inspa:view", scrollX: 0, scrollY: 0, selected: { x: 100, y: 60, width: 200, height: 40 } });
    expect(view.origin).toBe("http://localhost:4400");
  });
});
