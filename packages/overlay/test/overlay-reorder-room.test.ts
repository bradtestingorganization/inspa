// @vitest-environment happy-dom
// OV-8 (master doc › E06 Overlay): the editor's reorder drag makes the frame's own elements make room, one element
// picked by src + usage + nth, transform (`translate`) only, 180 ms --ease-out, jumping under reduced motion.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/client.js";
import { REORDER_EASE, REORDER_MS } from "../src/constants.js";
import { roomOffsets } from "../src/features/reorder-room.js";

const UI = "http://127.0.0.1:4318";
const SRC = "src/ui/Button.tsx:2:40";
let overlay: OverlayHandle;
let reduced = false;
let animations: Array<{ el: Element; frames: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean }>;

const $ = (id: string) => document.getElementById(id)! as HTMLElement;
const fromParent = (data: unknown, origin = UI) =>
  window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, origin, source: window.parent }));
const room = (extra: object) => fromParent({ type: "inspa:reorder-room", src: SRC, nth: 0, ...extra });
const translate = (id: string) => $(id).style.getPropertyValue("translate");

/** Rects by id: a column of three Buttons (40, 40 and 60 px tall, 10 px apart), and one more Button elsewhere. */
const RECTS: Record<string, [number, number, number, number]> = {
  a: [0, 0, 200, 40],
  b: [0, 50, 200, 40],
  c: [0, 100, 200, 60],
  other: [300, 0, 120, 40],
};

beforeEach(() => {
  reduced = false;
  animations = [];
  document.body.innerHTML = `
    <main>
      <div id="list">
        <button id="a" data-inspa-src="${SRC}" data-inspa-usage="src/App.tsx:9:9">Pay</button>
        <button id="b" data-inspa-src="${SRC}" data-inspa-usage="src/App.tsx:10:9">Send</button>
        <button id="c" data-inspa-src="${SRC}" data-inspa-usage="src/App.tsx:11:9">Archive</button>
      </div>
      <aside><button id="other" data-inspa-src="${SRC}" data-inspa-usage="src/App.tsx:20:9">Help</button></aside>
    </main>`;
  for (const [id, [x, y, w, h]] of Object.entries(RECTS)) {
    $(id).getBoundingClientRect = () => ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON() {} }) as DOMRect;
  }
  for (const id of ["list"])
    $(id).getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width: 200, height: 160, right: 200, bottom: 160, toJSON() {} }) as DOMRect;
  vi.spyOn(window, "matchMedia").mockImplementation((q: string) => ({ matches: q.includes("reduce") && reduced, media: q }) as MediaQueryList);
  (HTMLElement.prototype as unknown as { animate: unknown }).animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    const rec = { el: this, frames, options, cancelled: false };
    animations.push(rec);
    return { cancel: () => (rec.cancelled = true), onfinish: null } as unknown as Animation;
  };
  overlay = installOverlay({ mode: "design", storage: null, post: () => {} });
  fromParent({ type: "inspa:hello" });
});
afterEach(() => {
  overlay.destroy();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate;
});

describe("roomOffsets", () => {
  const homes = [
    { start: 0, size: 40 },
    { start: 50, size: 40 },
    { start: 100, size: 60 },
  ];
  it("packs the new order from the first slot, keeping the gaps", () => {
    expect(roomOffsets(homes, 0, 2)).toEqual([120, -50, -50]);
    expect(roomOffsets(homes, 2, 0)).toEqual([70, 70, -100]);
    expect(roomOffsets(homes, 1, 1)).toEqual([0, 0, 0]);
  });
});

describe("inspa:reorder-room (OV-8)", () => {
  it("slides the dragged instance and its neighbours into the drop's order, 180 ms --ease-out, transform only", () => {
    room({ target: { src: SRC, nth: 2, where: "after" } });
    expect(translate("a")).toBe("0px 120px");
    expect(translate("b")).toBe("0px -50px");
    expect(translate("c")).toBe("0px -50px");
    // The same component used elsewhere (same src, another nth) is left alone.
    expect(translate("other")).toBe("");
    expect(animations.map((x) => (x.el as HTMLElement).id).sort()).toEqual(["a", "b", "c"]);
    for (const x of animations) {
      expect(x.options).toMatchObject({ duration: REORDER_MS, easing: REORDER_EASE });
      expect(REORDER_MS).toBe(180);
      // Only `translate` is animated.
      for (const f of x.frames) expect(Object.keys(f)).toEqual(["translate"]);
    }
    expect(animations.find((x) => (x.el as HTMLElement).id === "a")!.frames).toEqual([{ translate: "0px 0px" }, { translate: "0px 120px" }]);
  });

  it("retargets on every drop change, from where each is drawn, cancelling the running slide", () => {
    room({ target: { src: SRC, nth: 2, where: "after" } });
    const first = animations.slice();
    room({ target: { src: SRC, nth: 1, where: "after" } }); // a lands between b and c
    expect(translate("a")).toBe("0px 50px");
    expect(translate("b")).toBe("0px -50px");
    expect(translate("c")).toBe(""); // back home
    expect(first.find((x) => (x.el as HTMLElement).id === "a")!.cancelled).toBe(true);
    const again = animations.slice(first.length).find((x) => (x.el as HTMLElement).id === "a")!;
    expect(again.frames).toEqual([{ translate: "0px 120px" }, { translate: "0px 50px" }]);
  });

  it("picks the element by src + usage + nth, and ignores a usage that doesn't match", () => {
    fromParent({ type: "inspa:reorder-room", src: SRC, usage: "src/App.tsx:11:9", nth: 2, target: { src: SRC, nth: 0, where: "before" } });
    expect(translate("c")).toBe("0px -100px");
    expect(translate("a")).toBe("0px 70px");
    expect(translate("b")).toBe("0px 70px");
    fromParent({ type: "inspa:discard-preview" });
    fromParent({ type: "inspa:reorder-room", src: SRC, usage: "src/App.tsx:99:9", nth: 2, target: { src: SRC, nth: 0, where: "before" } });
    for (const id of ["a", "b", "c"]) expect(translate(id)).toBe("");
  });

  it("jumps under reduced motion", () => {
    reduced = true;
    room({ target: { src: SRC, nth: 2, where: "after" } });
    expect(translate("a")).toBe("0px 120px");
    expect(animations).toHaveLength(0);
  });

  it("no target puts them back, animated; inspa:discard-preview drops it at once", () => {
    $("b").style.setProperty("translate", "1px 2px"); // the app's own translate comes back
    room({ target: { src: SRC, nth: 2, where: "after" } });
    animations = [];
    room({});
    expect(translate("a")).toBe("");
    expect(translate("b")).toBe("1px 2px");
    expect(translate("c")).toBe("");
    expect(animations.map((x) => (x.el as HTMLElement).id).sort()).toEqual(["a", "b", "c"]);

    room({ target: { src: SRC, nth: 2, where: "after" } });
    animations = [];
    fromParent({ type: "inspa:discard-preview" });
    expect(translate("a")).toBe("");
    expect(translate("b")).toBe("1px 2px");
    expect(animations).toHaveLength(0);
  });

  it("a landed move holds the preview until the page re-renders, then drops it without moving", async () => {
    room({ target: { src: SRC, nth: 2, where: "after" } });
    animations = [];
    room({ landed: true });
    expect(translate("a")).toBe("0px 120px");
    // Hot update: React restamps the moved nodes in their new order.
    $("a").setAttribute("data-inspa-usage", "src/App.tsx:11:9");
    await new Promise((r) => setTimeout(r, 0));
    expect(translate("a")).toBe("");
    expect(translate("b")).toBe("");
    expect(animations).toHaveLength(0);
  });

  it("a landed move with no re-render drops the preview after 2 s", () => {
    vi.useFakeTimers();
    try {
      room({ target: { src: SRC, nth: 2, where: "after" } });
      room({ landed: true });
      vi.advanceTimersByTime(1900);
      expect(translate("a")).toBe("0px 120px");
      vi.advanceTimersByTime(200);
      expect(translate("a")).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });
});
