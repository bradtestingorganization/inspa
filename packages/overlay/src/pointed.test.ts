// @vitest-environment jsdom
/**
 * #1585, #1763: the element a pointer event is on (./pointed.ts). jsdom has no layout and no hit test, so
 * each element's boxes and styles are given here, and `elementsFromPoint` answers the way Chromium's list hit
 * test does: the deepest element whose box holds the point first, skipping `pointer-events: none` and hidden
 * ones, a box drawn over others first. e2e/inline-pick.spec.ts runs the rule against the real quirk (the event
 * target on a `<q>`'s quote mark is the block that holds it) in Chromium, and in Firefox, which has no quirk.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OVERLAY_ATTRIBUTE } from "./constants.js";
import { pointedElement, pointedTarget } from "./pointed.js";

type Rect = [x: number, y: number, w: number, h: number];
interface Layout {
  rects?: Rect[];
  pointerEvents?: string;
  visibility?: string;
  before?: string;
  after?: string;
  /** A box of this element (say a positioned `::after`) that lies over everything at these rects. */
  over?: Rect[];
}
const layouts = new Map<Element, Layout>();
let listed = 0;

function lay(el: Element, layout: Layout): Element {
  layouts.set(el, layout);
  el.getClientRects = () => {
    throw new Error("pointedElement reads no boxes: the browser's hit test does");
  };
  return el;
}

const inRects = (rects: Rect[] | undefined, x: number, y: number) => (rects ?? []).some(([rx, ry, w, h]) => x >= rx && x <= rx + w && y >= ry && y <= ry + h);
const depth = (el: Element) => {
  let d = 0;
  for (let n: Element | null = el; n; n = n.parentElement) d++;
  return d;
};

/** Chromium's `elementsFromPoint`, from the layouts above. */
function elementsFromPoint(x: number, y: number): Element[] {
  listed++;
  const all = [...layouts.keys()].filter((el) => el.isConnected);
  const over = all.filter((el) => inRects(layouts.get(el)!.over, x, y));
  const shown = (el: Element) => {
    for (let n: Element | null = el; n; n = n.parentElement) {
      const l = layouts.get(n);
      if (l?.pointerEvents === "none" || l?.visibility === "hidden") return false;
    }
    return true;
  };
  const under = all
    .filter((el) => inRects(layouts.get(el)!.rects, x, y) && shown(el))
    .map((el, i) => ({ el, i }))
    .sort((a, b) => depth(b.el) - depth(a.el) || b.i - a.i)
    .map((e) => e.el);
  return [...over, ...under.filter((el) => !over.includes(el)), document.body, document.documentElement];
}

function page(html: string): (sel: string) => Element {
  document.body.innerHTML = html;
  return (sel) => document.querySelector(sel)!;
}

beforeEach(() => {
  listed = 0;
  Object.defineProperty(document, "elementsFromPoint", { value: elementsFromPoint, configurable: true, writable: true });
  vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
    const l = layouts.get(el) ?? {};
    const content = pseudo === "::before" ? (l.before ?? "none") : pseudo === "::after" ? (l.after ?? "none") : "normal";
    return { content } as unknown as CSSStyleDeclaration;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
  layouts.clear();
  document.body.innerHTML = "";
});

const QUOTE = { before: "open-quote", after: "close-quote" };

/** The repro: a block holding a span holding a q, the q's opening quote at x 24..30, its text after. */
function repro() {
  const $ = page(`<div id="div"><span id="span"><q id="q">deep</q></span></div>`);
  lay($("#div"), { rects: [[24, 0, 856, 20]] });
  lay($("#span"), { rects: [[24, 0, 147, 20]] });
  lay($("#q"), { rects: [[24, 0, 147, 20]], ...QUOTE });
  return $;
}

describe("pointedElement", () => {
  it("a quote mark the browser hit as the block picks the <q> that draws it (#1585)", () => {
    const $ = repro();
    expect(pointedElement($("#div"), 27, 10)).toBe($("#q"));
    expect(pointedElement($("#div"), 167, 10)).toBe($("#q"));
  });

  it("a hit on the element itself, or beside what is inline in it, stands", () => {
    const $ = repro();
    expect(pointedElement($("#q"), 27, 10)).toBe($("#q"));
    expect(pointedElement($("#div"), 500, 10)).toBe($("#div")); // right of the line
  });

  it("an element that draws no quote marks never takes the hit from the browser", () => {
    const $ = page(`<p id="p"><a id="a">link</a> text on the next line</p>`);
    lay($("#p"), { rects: [[0, 0, 400, 40]] });
    lay($("#a"), { rects: [[0, 0, 30, 30]] });
    expect(pointedElement($("#p"), 10, 25)).toBe($("#p"));
  });

  it("a <q> in a <q>: the inner one on its own quote marks, the outer one on its", () => {
    const $ = page(`<p id="p"><q id="outer">outer <q id="inner">inner</q></q></p>`);
    lay($("#p"), { rects: [[0, 0, 400, 20]] });
    lay($("#outer"), { rects: [[0, 0, 100, 20]], ...QUOTE });
    lay($("#inner"), { rects: [[50, 0, 40, 20]], ...QUOTE });
    expect(pointedElement($("#p"), 52, 10)).toBe($("#inner"));
    expect(pointedElement($("#p"), 3, 10)).toBe($("#outer"));
  });

  it("every one of 300 <q>s in a paragraph, the first as surely as the last (#1763)", () => {
    const $ = page(`<p id="p">${Array.from({ length: 300 }, (_, i) => `<q id="q${i}">w${i}</q>`).join(" ")}</p>`);
    lay($("#p"), { rects: [[0, 0, 900, 400]] });
    const at = (i: number): [number, number] => [(i % 10) * 90 + 2, Math.floor(i / 10) * 13 + 5];
    for (let i = 0; i < 300; i++) lay($(`#q${i}`), { rects: [[(i % 10) * 90, Math.floor(i / 10) * 13, 60, 12]], ...QUOTE });
    for (let i = 0; i < 300; i++) expect(pointedElement($("#p"), ...at(i)).id, `q${i}`).toBe(`q${i}`);
  });

  it("one hit test of the browser's, however many elements the hit holds (#1763)", () => {
    const spans = Array.from({ length: 20_000 }, (_, i) => `<span>w${i}</span>`).join(" ");
    const $ = page(`<div id="d">${spans} <q id="q">last</q></div>`);
    lay($("#d"), { rects: [[0, 0, 400, 20_000]] });
    lay($("#q"), { rects: [[0, 19_990, 40, 10]], ...QUOTE });
    expect(pointedElement($("#d"), 2, 19_995)).toBe($("#q"));
    expect(pointedElement($("#d"), 300, 15_000)).toBe($("#d"));
    expect(listed).toBe(2); // and no element's boxes were read (lay makes getClientRects throw)
  });

  it("through a button, an inline-block or a display: contents wrapper, the <q> is what is pointed at (#1763)", () => {
    for (const html of [
      `<div id="d"><button id="w"><q id="q">quoted</q></button></div>`,
      `<div id="d"><span id="w" style="display: inline-block"><q id="q">quoted</q></span></div>`,
      `<div id="d"><span id="w" style="display: contents"><q id="q">quoted</q></span></div>`,
    ]) {
      const $ = page(html);
      lay($("#d"), { rects: [[0, 0, 400, 20]] });
      if (!html.includes("contents")) lay($("#w"), { rects: [[0, 0, 100, 20]] });
      lay($("#q"), { rects: [[4, 0, 62, 20]], ...QUOTE });
      expect(pointedElement($("#d"), 7, 10), html).toBe($("#q"));
      expect(pointedElement($("#d"), 63, 10), html).toBe($("#q"));
      expect(pointedElement($("#d"), 300, 10), html).toBe($("#d"));
    }
  });

  it("quote marks an app's own CSS draws on another element", () => {
    const $ = page(`<div id="d"><span id="s">said</span></div>`);
    lay($("#d"), { rects: [[0, 0, 400, 20]] });
    lay($("#s"), { rects: [[0, 0, 60, 20]], ...QUOTE });
    expect(pointedElement($("#d"), 3, 10)).toBe($("#s"));
  });

  it("a link whose positioned ::after lies over its <q>: the link, which is what is seen there (#1763)", () => {
    const $ = page(`<p id="p"><a id="a"><q id="q">quoted</q></a></p>`);
    lay($("#p"), { rects: [[0, 0, 400, 20]] });
    lay($("#a"), { rects: [[0, 0, 60, 20]], over: [[0, 0, 60, 20]] });
    lay($("#q"), { rects: [[0, 0, 60, 20]], ...QUOTE });
    expect(pointedElement($("#a"), 3, 10)).toBe($("#a"));
  });

  it("what the browser does not list stays out: pointer-events none, hidden; and SVG, the overlay", () => {
    for (const layout of [{ pointerEvents: "none" }, { visibility: "hidden" }] as Layout[]) {
      const $ = page(`<button id="b"><q id="q">quoted</q></button>`);
      lay($("#b"), { rects: [[0, 0, 100, 20]] });
      lay($("#q"), { rects: [[0, 0, 60, 20]], ...QUOTE, ...layout });
      expect(pointedElement($("#b"), 3, 10), JSON.stringify(layout)).toBe($("#b"));
    }
    const $ = page(`<div id="d"><svg id="svg"><text id="t">x</text></svg><span id="o" ${OVERLAY_ATTRIBUTE}="label"></span></div>`);
    lay($("#d"), { rects: [[0, 0, 100, 20]] });
    lay($("#svg"), { rects: [[0, 0, 40, 20]] });
    lay($("#t"), { rects: [[0, 0, 40, 20]], ...QUOTE });
    lay($("#o"), { rects: [[50, 0, 40, 20]], ...QUOTE });
    expect(pointedElement($("#d"), 3, 10)).toBe($("#d"));
    expect(pointedElement($("#d"), 60, 10)).toBe($("#d"));
  });

  it("no-open-quote draws nothing; no point, or no elementsFromPoint, changes nothing", () => {
    const $ = repro();
    expect(pointedElement($("#div"), Number.NaN, 10)).toBe($("#div"));
    layouts.get($("#q"))!.before = "no-open-quote";
    layouts.get($("#q"))!.after = "no-close-quote";
    expect(pointedElement($("#div"), 27, 10)).toBe($("#div"));
    layouts.get($("#q"))!.before = "open-quote";
    delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
    expect(pointedElement($("#div"), 27, 10)).toBe($("#div"));
  });
});

describe("pointedTarget", () => {
  it("corrects a mouse event's target and passes anything else through", () => {
    const $ = repro();
    const move = new MouseEvent("mousemove", { clientX: 27, clientY: 10, bubbles: true });
    let seen: EventTarget | null = null;
    $("#div").addEventListener("mousemove", (e) => (seen = pointedTarget(e)));
    $("#div").dispatchEvent(move);
    expect(seen).toBe($("#q"));
    const key = new KeyboardEvent("keydown", { bubbles: true });
    $("#div").addEventListener("keydown", (e) => (seen = pointedTarget(e)));
    $("#div").dispatchEvent(key);
    expect(seen).toBe($("#div"));
  });
});
