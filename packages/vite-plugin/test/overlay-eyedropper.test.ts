// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, OVERLAY_ATTRIBUTE, type OverlayHandle } from "../src/overlay/client.js";
import { readColors } from "../src/overlay/eyedropper.js";
import type { EyedropperSampleMessage, OverlayToUiMessage } from "../src/overlay/protocol.js";

const PAGE = `
  <main id="page" data-inspa-src="src/Page.tsx:10:5" data-inspa-component="Page">
    <span id="pill" style="color: rgb(18, 122, 70); background-color: rgb(227, 246, 236)" data-inspa-src="src/StatusPill.tsx:16:10" data-inspa-component="StatusPill">Paid</span>
    <button id="btn" style="border: 1px solid rgb(227, 229, 234)" data-inspa-src="src/ui/Button.tsx:5:3" data-inspa-component="Button" data-inspa-usage="src/Page.tsx:12:7">Save</button>
  </main>`;

describe("readColors (#382)", () => {
  const styleOf = (props: Record<string, string>) => () => ({ getPropertyValue: (p: string) => props[p] ?? "" });
  it("reads text, background and a visible border colour", () => {
    const el = document.createElement("div");
    expect(
      readColors(el, styleOf({ color: "rgb(1, 2, 3)", "background-color": "rgba(0, 0, 0, 0)", "border-top-width": "1px", "border-top-style": "solid", "border-top-color": "rgb(4, 5, 6)" })),
    ).toEqual({ text: "rgb(1, 2, 3)", background: "rgba(0, 0, 0, 0)", border: "rgb(4, 5, 6)" });
  });
  it("no border colour when the border is not drawn", () => {
    const el = document.createElement("div");
    expect(readColors(el, styleOf({ color: "red", "border-top-width": "0px", "border-top-style": "solid", "border-top-color": "red" })).border).toBe("");
    expect(readColors(el, styleOf({ color: "red", "border-top-width": "2px", "border-top-style": "none", "border-top-color": "red" })).border).toBe("");
  });
});

describe("overlay eyedropper pick mode (#382)", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const send = (data: unknown) =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin: "http://localhost:4400" }));
  const mouse = (id: string, type: string) => $(id).dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 1, clientY: 1 }));
  const samples = () => messages.filter((m): m is EyedropperSampleMessage => m.type === "inspa:eyedropper-sample");
  const outline = () => document.querySelector<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="eyedropper"]`)!;

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = PAGE;
    messages = [];
    overlay = installOverlay({ post: (msg) => messages.push(msg), mode: "edit", settleMs: 5 });
  });
  afterEach(() => overlay.destroy());

  it("hover posts the element's colours; a click picks without selecting, and the app sees no click", () => {
    overlay.select($("btn"));
    messages = [];
    let appClicks = 0;
    $("pill").addEventListener("click", () => appClicks++);
    send({ type: "inspa:eyedropper", on: true });
    mouse("pill", "mousemove");
    const hover = samples().at(-1)!;
    expect(hover.event).toBe("hover");
    expect(hover.sample).toMatchObject({ src: "src/StatusPill.tsx:16:10", component: "StatusPill", tag: "span", label: "<StatusPill> src/StatusPill.tsx:16" });
    expect(hover.sample!.background.replace(/\s/g, "")).toMatch(/227,246,236/);
    expect(hover.sample!.text.replace(/\s/g, "")).toMatch(/18,122,70/);
    expect(outline().style.display).toBe("block");
    // Moving within the same element does not re-post.
    const n = samples().length;
    mouse("pill", "mousemove");
    expect(samples().length).toBe(n);

    mouse("pill", "mousedown");
    mouse("pill", "mouseup");
    mouse("pill", "click");
    expect(appClicks).toBe(0);
    const pick = samples().at(-1)!;
    expect(pick.event).toBe("pick");
    expect(pick.sample?.src).toBe("src/StatusPill.tsx:16:10");
    // The selection is untouched and no select was posted.
    expect(overlay.selected).toBe($("btn"));
    expect(messages.some((m) => m.type === "inspa:select" || m.type === "inspa:deselect")).toBe(false);
    // Pick mode ended: the next click selects as usual.
    expect(outline().style.display).toBe("none");
    mouse("pill", "click");
    expect(overlay.selected).toBe($("pill"));
  });

  it("Esc cancels pick mode and keeps the selection", () => {
    overlay.select($("btn"));
    send({ type: "inspa:eyedropper", on: true });
    mouse("pill", "mousemove");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(samples().at(-1)).toMatchObject({ event: "cancel", sample: null });
    expect(overlay.selected).toBe($("btn"));
    expect(outline().style.display).toBe("none");
  });

  it("the border colour is reported when the element has a border", () => {
    send({ type: "inspa:eyedropper", on: true });
    mouse("btn", "mousemove");
    expect(samples().at(-1)!.sample!.border.replace(/\s/g, "")).toMatch(/227,229,234/);
  });

  it("off: events go to the normal overlay", () => {
    send({ type: "inspa:eyedropper", on: true });
    send({ type: "inspa:eyedropper", on: false });
    mouse("pill", "click");
    expect(samples()).toEqual([]);
    expect(overlay.selected).toBe($("pill"));
  });
});
