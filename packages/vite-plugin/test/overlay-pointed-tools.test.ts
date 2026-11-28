// @vitest-environment happy-dom
// #1763: every overlay tool that picks the element under the pointer takes it from overlay/pointed.ts, so the
// quote mark of a <q> is that <q> for the eyedropper, insert, presence and the design-mode drag, as it is for
// hover and click (#1585). happy-dom does no layout: each element's box fragments and the styles that matter
// are given here, and `elementsFromPoint` lists the deepest element whose box holds the point first, as
// Chromium's list hit test does. The events are dispatched on the block, which is what Chromium's event target
// is on a quote mark.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import type { EyedropperSampleMessage, InsertDropMessage, OverlayToUiMessage, ReorderPreviewMessage } from "../src/overlay/protocol.js";

type Rect = [x: number, y: number, w: number, h: number];
const styles = new Map<Element, Record<string, string>>();
const boxes = new Map<Element, Rect[]>();
const pseudoContent = new Map<Element, string>();

function lay(el: Element, rects: Rect[], style: Record<string, string> = {}) {
  const list = rects.map(([x, y, w, h]) => ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, x, y }) as DOMRect);
  el.getClientRects = () => Object.assign([...list], { item: (i: number) => list[i] ?? null }) as unknown as DOMRectList;
  const [x, y, w, h] = rects.length ? [Math.min(...rects.map((r) => r[0])), rects[0]![1], Math.max(...rects.map((r) => r[0] + r[2])) - Math.min(...rects.map((r) => r[0])), rects[0]![3]] : [0, 0, 0, 0];
  el.getBoundingClientRect = () => ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON: () => ({}) }) as DOMRect;
  styles.set(el, { visibility: "visible", pointerEvents: "auto", ...style });
  boxes.set(el, rects);
}

/** Chromium's `elementsFromPoint`: the elements whose boxes hold the point, deepest first. */
function elementsFromPoint(x: number, y: number): Element[] {
  const depth = (el: Element) => {
    let d = 0;
    for (let n: Element | null = el; n; n = n.parentElement) d++;
    return d;
  };
  return [...boxes]
    .filter(([el, rects]) => el.isConnected && rects.some(([rx, ry, w, h]) => x >= rx && x <= rx + w && y >= ry && y <= ry + h))
    .map(([el]) => el)
    .sort((a, b) => depth(b) - depth(a));
}

/** A <q> as a browser lays it out: opening quote 4..10, text, closing quote. */
function layQuote(q: Element, left: number, textWidth: number) {
  lay(q, [[left, 0, 6, 20], [left + 6, 0, textWidth, 20], [left + 6 + textWidth, 0, 6, 20]], { display: "inline" });
  pseudoContent.set(q, "open-quote");
}

beforeEach(() => {
  Object.defineProperty(document, "elementsFromPoint", { value: elementsFromPoint, configurable: true, writable: true });
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
    const cs = real(el);
    const own = pseudo ? (pseudoContent.has(el) ? { content: pseudoContent.get(el)!, position: "static" } : { content: "none", position: "static" }) : styles.get(el);
    if (!own) return cs;
    return new Proxy(cs, {
      get(target, prop) {
        if (typeof prop === "string" && prop in own) return own[prop as keyof typeof own];
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  styles.clear();
  boxes.clear();
  pseudoContent.clear();
  delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
});

const send = (data: unknown, origin = "http://localhost:4400") =>
  window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin }));
const mouse = (target: Element, type: string, init: MouseEventInit = {}) => {
  const Ctor = type.startsWith("pointer") && typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
  target.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, button: 0, ...init }));
};
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

const Q_SRC = "src/P.tsx:4:7";

describe("a <q>'s quote mark is the <q> in every tool (#1763)", () => {
  let messages: { msg: OverlayToUiMessage; origin?: string }[];
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const msgs = () => messages.map((m) => m.msg);

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = `
      <main id="page" data-inspa-src="src/P.tsx:1:1" data-inspa-component="P">
        <div id="d" data-inspa-src="src/P.tsx:2:3" data-inspa-component="P"><span id="s" data-inspa-src="src/P.tsx:3:5" data-inspa-component="P"><q id="q" data-inspa-src="${Q_SRC}" data-inspa-component="P">deep</q></span></div>
      </main>`;
    lay($("page"), [[0, 0, 800, 100]], { display: "block" });
    lay($("d"), [[0, 0, 400, 20]], { display: "block" });
    lay($("s"), [[4, 0, 62, 20]], { display: "inline" });
    layQuote($("q"), 4, 50);
    messages = [];
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }), mode: "edit", settleMs: 5, storage: null });
  });
  afterEach(() => overlay.destroy());

  it("hover and click (#1585)", () => {
    mouse($("d"), "mousemove", { clientX: 7, clientY: 10 });
    expect(msgs().filter((m) => m.type === "inspa:hover").at(-1)).toMatchObject({ element: { src: Q_SRC } });
    mouse($("d"), "click", { clientX: 7, clientY: 10 });
    expect(overlay.selected).toBe($("q"));
  });

  it("the eyedropper samples the <q>, on hover and on the pick", () => {
    send({ type: "inspa:eyedropper", on: true });
    mouse($("d"), "mousemove", { clientX: 7, clientY: 10 });
    const samples = () => msgs().filter((m): m is EyedropperSampleMessage => m.type === "inspa:eyedropper-sample");
    expect(samples().at(-1)).toMatchObject({ event: "hover", sample: { src: Q_SRC, tag: "q" } });
    mouse($("d"), "mousedown", { clientX: 63, clientY: 10 });
    mouse($("d"), "mouseup", { clientX: 63, clientY: 10 });
    mouse($("d"), "click", { clientX: 63, clientY: 10 }); // the closing quote
    expect(samples().at(-1)).toMatchObject({ event: "pick", sample: { src: Q_SRC, tag: "q" } });
  });

  it("insert drops at the <q>", () => {
    send({ type: "inspa:insert-begin", label: "<Button>" });
    mouse($("d"), "mousemove", { clientX: 7, clientY: 10 });
    mouse($("d"), "click", { clientX: 7, clientY: 10 });
    const drop = msgs().find((m): m is InsertDropMessage => m.type === "inspa:insert-drop");
    expect(drop?.target.src).toBe(Q_SRC);
  });

  it("presence anchors the pointer to the <q>", async () => {
    send({ type: "inspa:watch-pointer", on: true }, "http://localhost:4500");
    mouse($("d"), "pointermove", { clientX: 7, clientY: 10 });
    await frame();
    const pointer = msgs().filter((m) => m.type === "inspa:pointer").at(-1) as { cursor?: { anchor?: { src: string } } } | undefined;
    expect(pointer?.cursor?.anchor?.src).toBe(Q_SRC);
  });
});

describe("the design-mode drag starts only on the selected element, as a click there would pick it (#1763)", () => {
  let messages: OverlayToUiMessage[];
  let overlay: OverlayHandle;
  const $ = (id: string) => document.getElementById(id)!;
  const reorders = () => messages.filter((m): m is ReorderPreviewMessage => m.type === "inspa:reorder-preview");
  const drag = (x: number) => {
    const item = $("item");
    mouse(item, "pointerdown", { clientX: x, clientY: 10 });
    mouse(item, "pointermove", { clientX: 200, clientY: 10, buttons: 1 });
    mouse(item, "pointermove", { clientX: 345, clientY: 10, buttons: 1 });
    mouse(item, "pointerup", { clientX: 345, clientY: 10 });
    mouse(item, "mouseup", { clientX: 345, clientY: 10 });
    mouse(item, "click", { clientX: 345, clientY: 10 });
  };

  beforeEach(() => {
    sessionStorage.clear();
    // A flex row: the item is a flex item (a block of its own) holding a <q>; Chromium hits the item on the <q>'s quote mark.
    document.body.innerHTML = `
      <div id="bar" style="display:flex" data-inspa-src="src/R.tsx:1:1" data-inspa-component="R">
        <span id="item" data-inspa-src="src/R.tsx:2:3" data-inspa-component="R"><q id="q" data-inspa-src="src/R.tsx:3:5" data-inspa-component="R">said</q> more</span>
        <button id="b" data-inspa-src="src/R.tsx:4:3" data-inspa-component="R">Go</button>
      </div>`;
    lay($("bar"), [[0, 0, 600, 20]], { display: "flex" });
    lay($("item"), [[0, 0, 200, 20]], { display: "block" });
    layQuote($("q"), 60, 30); // opening quote 60..66, away from the edge handles
    lay($("b"), [[250, 0, 100, 20]], { display: "block" });
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), mode: "design", storage: null });
    mouse($("item"), "click", { clientX: 150, clientY: 10 });
    expect(overlay.selected).toBe($("item"));
  });
  afterEach(() => overlay.destroy());

  it("pressing the quote mark of a <q> inside the selected item does not drag the item, as pressing its text does not", () => {
    drag(63);
    expect(reorders()).toEqual([]);
  });

  it("pressing the item's own text drags it", () => {
    drag(150);
    expect(reorders()).toHaveLength(1);
  });
});
