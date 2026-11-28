// @vitest-environment happy-dom
// Measure and redlines in the overlay (#280): Alt-hover draws distances with
// token names, token hover over padding, the grid overlay, one frame at a time.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { installOverlay, OVERLAY_ATTRIBUTE, type OverlayHandle } from "../src/overlay/client.js";
import type { MeasureMessage, OverlayToUiMessage } from "../src/overlay/protocol.js";

function setRect(el: Element, x: number, y: number, width: number, height: number) {
  el.getBoundingClientRect = () =>
    ({ x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;
}

function mouse(target: EventTarget, type: string, init: MouseEventInit = {}) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init });
  target.dispatchEvent(e);
  return e;
}

// Negative checks ("nothing is drawn") still wait one fixed frame, since there is nothing to wait for.
const frame = () => new Promise((r) => setTimeout(r, 40));
// Positive checks poll for the condition instead of sleeping a fixed frame, so they hold under load (#539).
const until = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 10 });
const fromParent = (data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, source: window.parent }));

const BODY = `
  <div id="page" style="padding: 24px 16px" data-inspa-src="src/Page.tsx:10:5" data-inspa-component="Page">
    <h1 id="title" data-inspa-src="src/Page.tsx:11:7" data-inspa-component="Page">Invoices</h1>
    <table id="table" data-inspa-src="src/Table.tsx:5:5" data-inspa-component="Table"><tr><td>x</td></tr></table>
  </div>`;

function layout(doc: Document) {
  const $ = (id: string) => doc.getElementById(id)!;
  setRect($("page"), 0, 0, 600, 300);
  setRect($("title"), 16, 24, 300, 40);
  setRect($("table"), 16, 77, 568, 199);
}

describe("measure mode (#280)", () => {
  let overlay: OverlayHandle;
  let messages: OverlayToUiMessage[];
  const $ = (id: string) => document.getElementById(id)! as HTMLElement;
  const measures = () => messages.filter((m): m is MeasureMessage => m.type === "inspa:measure").map((m) => m.measure);
  const shownLabels = () => [...document.querySelectorAll<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="redline-label"]`)].filter((l) => l.style.display !== "none");
  const labels = () => shownLabels().map((l) => l.textContent);

  beforeEach(() => {
    document.head.innerHTML = `<style>:root { --space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px; --space-5: 24px; }</style>`;
    document.body.innerHTML = BODY;
    layout(document);
    messages = [];
    overlay = installOverlay({ post: (m) => messages.push(m), mode: "edit", storage: null });
  });
  afterEach(() => overlay.destroy());

  it("Alt-hovering a sibling draws the distance labelled off-scale with the nearest token", async () => {
    mouse($("title"), "click", { clientX: 50, clientY: 40 });
    mouse($("table"), "mouseover", { clientX: 100, clientY: 150, altKey: true });
    // title bottom 64 → table top 77: 13px.
    await until(() => expect(labels()).toEqual(["13px · off-scale (nearest: --space-3)"]));
    expect(measures().at(-1)).toEqual({
      kind: "distance",
      from: "src/Page.tsx:11:7",
      to: "src/Table.tsx:5:5",
      lines: [{ side: "bottom", px: 13, offScale: true, nearest: "--space-3" }],
    });
  });

  it("names the token when the distance is on the scale; parent edges when hovering the parent", async () => {
    setRect($("table"), 16, 76, 568, 200);
    mouse($("title"), "click", { clientX: 50, clientY: 40 });
    mouse($("table"), "mouseover", { clientX: 100, clientY: 150, altKey: true });
    await until(() => expect(labels()).toEqual(["12px · --space-3"]));
    // The parent, away from its padding: the selection's distances to its edges.
    mouse($("page"), "mousemove", { clientX: 400, clientY: 50, altKey: true });
    await until(() =>
      expect(labels()).toEqual(["24px · --space-5", "284px · off-scale (nearest: --space-5)", "236px · off-scale (nearest: --space-5)", "16px · --space-4"]),
    );
  });

  it("without Alt, or without a selection, nothing is measured", async () => {
    mouse($("table"), "mouseover", { clientX: 100, clientY: 150, altKey: true });
    await frame(); // intentional: proves nothing is drawn within a frame
    expect(labels()).toEqual([]);
    mouse($("title"), "click", { clientX: 50, clientY: 40 });
    mouse($("table"), "mouseover", { clientX: 100, clientY: 150, altKey: false });
    await frame(); // intentional: proves nothing is drawn within a frame
    expect(labels()).toEqual([]);
    expect(measures().every((m) => m === null)).toBe(true);
  });

  it("releasing Alt clears the redlines and posts measure: null", async () => {
    mouse($("title"), "click", { clientX: 50, clientY: 40 });
    mouse($("table"), "mouseover", { clientX: 100, clientY: 150, altKey: true });
    await until(() => expect(labels()).toHaveLength(1));
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", altKey: false }));
    await until(() => {
      expect(labels()).toEqual([]);
      expect(measures().at(-1)).toBeNull();
    });
  });

  it("token hover: Alt over an element's padding shows that padding's token", async () => {
    mouse($("title"), "click", { clientX: 50, clientY: 40 });
    // Page padding-top is 24px: (300, 10) is in it.
    mouse($("page"), "mousemove", { clientX: 300, clientY: 10, altKey: true });
    await until(() => expect(measures().at(-1)).toEqual({ kind: "spacing", src: "src/Page.tsx:10:5", region: "padding", line: { side: "top", px: 24, token: "--space-5", offScale: false } }));
    expect(labels()).toContain("padding-top · 24px · --space-5");
    const region = document.querySelector<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="spacing-region"]`)!;
    expect(region.style.display).toBe("block");
    expect(region.style.height).toBe("24px");
    // The canvas kit's padding tint (#63): .k-pad, coloured by --measure-soft from the kit, not inline.
    expect(region.className).toBe("k-pad");
    expect(region.style.background).toBe("");
    expect(region.style.border).toBe("");
  });

  it("labels are the canvas kit's .k-measure, pink for on- and off-scale values alike (#63)", async () => {
    mouse($("title"), "click", { clientX: 50, clientY: 40 });
    mouse($("page"), "mousemove", { clientX: 400, clientY: 50, altKey: true });
    await until(() => expect(labels()).toHaveLength(4));
    const shown = shownLabels();
    expect(shown.map((l) => l.getAttribute("data-off-scale"))).toEqual(["false", "true", "true", "false"]);
    for (const l of shown) {
      expect(l.className).toBe("k-measure");
      expect(l.style.display).toBe("inline-flex");
      // The colour comes from .k-measure (--measure); nothing inline paints an off-scale value another colour.
      expect(l.style.background).toBe("");
      expect(l.style.backgroundColor).toBe("");
    }
    // Vertical redlines (top / bottom): the 16 px label is centred on the line's middle.
    // The bottom line runs from the title's bottom (64) to the page's (300): middle 182, label top 174.
    expect(shown[2]!.style.top).toBe("174px");
  });

  it("inspa:grid shows the layout grid from the defaults, then from the app's tokens", async () => {
    const grid = () => document.querySelector<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="grid"]`)!;
    expect(grid().style.display).toBe("none");
    fromParent({ type: "inspa:grid", version: 1, on: true });
    await until(() => expect(grid().style.display).toBe("block"));
    expect(grid().getAttribute("data-baseline")).toBe("8");
    document.documentElement.style.setProperty("--grid-columns", "4");
    document.documentElement.style.setProperty("--baseline", "4px");
    window.dispatchEvent(new Event("resize"));
    await until(() => expect(grid().getAttribute("data-baseline")).toBe("4"));
    const shown = [...document.querySelectorAll<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="grid-column"]`)].filter((c) => c.style.display === "block");
    expect(shown.length).toBe(Number(grid().getAttribute("data-columns")));
    fromParent({ type: "inspa:grid", version: 1, on: false });
    await until(() => expect(grid().style.display).toBe("none"));
  });

  it("Breakpoints: measuring in one frame draws nothing in another frame's overlay", async () => {
    const other = new Window({ url: "http://localhost:5173/" });
    other.document.write(`<!doctype html><html><head></head><body>${BODY}</body></html>`);
    layout(other.document as unknown as Document);
    const otherMessages: OverlayToUiMessage[] = [];
    const otherOverlay = installOverlay({ window: other as unknown as globalThis.Window, post: (m) => otherMessages.push(m), mode: "edit", storage: null });
    try {
      // Both frames have the selection (the UI mirrors it); the designer Alt-hovers in this one.
      otherOverlay.select(other.document.getElementById("title") as unknown as Element);
      mouse($("title"), "click", { clientX: 50, clientY: 40 });
      mouse($("table"), "mouseover", { clientX: 100, clientY: 150, altKey: true });
      await until(() => expect(labels()).toHaveLength(1));
      await new Promise((r) => other.setTimeout(r, 40)); // intentional: proves the other frame draws nothing within a frame
      const otherLabels = [...other.document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="redline-label"]`)].filter(
        (l) => (l as unknown as HTMLElement).style.display !== "none",
      );
      expect(otherLabels).toHaveLength(0);
      expect(otherMessages.some((m) => m.type === "inspa:measure")).toBe(false);
    } finally {
      otherOverlay.destroy();
      await other.happyDOM.close();
    }
  });
});
