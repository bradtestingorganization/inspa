// @vitest-environment happy-dom
// Live presence (#739): the overlay posts the pointer (anchored to stamped elements) and draws peers' cursors.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OVERLAY_ATTRIBUTE, installOverlay, type OverlayHandle } from "../src/client.js";
import {
  anchorFor,
  createPresence,
  parsePeers,
  parseSelections,
  personSlot,
  selectionChipText,
  MAX_PEER_SELECTIONS,
  resolveAnchor,
  stepSpring,
  CURSOR_SPRING,
  MAX_PEER_CURSORS,
  PERSON_COLOURS,
} from "../src/presence.js";
import type { OverlayToUiMessage } from "../src/protocol.js";

function fixture() {
  document.body.innerHTML = `
    <table><tbody>
      <tr><td id="a" data-inspa-src="src/T.tsx:5:9">A</td><td id="b" data-inspa-src="src/T.tsx:5:9">B</td></tr>
    </tbody></table>
    <p id="plain">no stamp</p>`;
  return (id: string) => document.getElementById(id)!;
}

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;

describe("presence in the overlay (#739)", () => {
  let messages: { msg: OverlayToUiMessage; origin?: string }[];
  let overlay: OverlayHandle;
  let $: (id: string) => HTMLElement;
  const send = (data: unknown, origin = "http://localhost:4500") =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin }));
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));
  const pointers = () => messages.filter((m) => m.msg.type === "inspa:pointer");
  const cursors = () => [...document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="peer-cursor"]`)] as HTMLElement[];
  const move = (target: Element, clientX: number, clientY: number) =>
    target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX, clientY }));

  beforeEach(() => {
    sessionStorage.clear();
    $ = fixture();
    $("a").getBoundingClientRect = () => rect(10, 20, 100, 40);
    $("b").getBoundingClientRect = () => rect(110, 20, 200, 40);
    messages = [];
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }) });
  });
  afterEach(() => overlay.destroy());

  it("anchors: the src, which element with that src, and where in its box", () => {
    expect(anchorFor(document, $("b"), 160, 30)).toEqual({ src: "src/T.tsx:5:9", n: 1, fx: 0.25, fy: 0.25 });
    expect(anchorFor(document, $("a"), 0, 100)).toEqual({ src: "src/T.tsx:5:9", n: 0, fx: 0, fy: 1 });
    expect(anchorFor(document, $("plain"), 0, 0)).toBeUndefined();
    expect(resolveAnchor(document, { src: "src/T.tsx:5:9", n: 1 })).toBe($("b"));
    expect(resolveAnchor(document, { src: 'src/"odd".tsx:1:1', n: 0 })).toBeNull();
  });

  it("posts nothing until asked; then one pointer per frame to the asking origin, and null on leave", async () => {
    move($("b"), 160, 30);
    await flush();
    expect(pointers()).toHaveLength(0);

    send({ type: "inspa:watch-pointer", on: true });
    move($("a"), 20, 30);
    move($("b"), 160, 30);
    await flush();
    expect(pointers()).toEqual([
      {
        msg: { type: "inspa:pointer", version: 1, cursor: { x: 160, y: 30, anchor: { src: "src/T.tsx:5:9", n: 1, fx: 0.25, fy: 0.25 } } },
        origin: "http://localhost:4500",
      },
    ]);
    move($("plain"), 5, 6);
    await flush();
    expect(pointers()[1]!.msg).toEqual({ type: "inspa:pointer", version: 1, cursor: { x: 5, y: 6 } });

    window.dispatchEvent(new MouseEvent("mouseout", { relatedTarget: null }));
    expect(pointers()[2]!.msg).toEqual({ type: "inspa:pointer", version: 1, cursor: null });

    send({ type: "inspa:watch-pointer", on: false });
    move($("a"), 20, 30);
    await flush();
    expect(pointers()).toHaveLength(3);
  });

  it("draws peers' named cursors at their anchor element, falls back to page coordinates, and removes them", async () => {
    send({
      type: "inspa:peer-cursors",
      cursors: [
        { id: "p1", name: "Ada <b>", color: "#D9480F", x: 999, y: 999, anchor: { src: "src/T.tsx:5:9", n: 1, fx: 0.5, fy: 0.5 } },
        { id: "p2", name: "Bo", color: "red;background:url(x)", x: 40, y: 50 },
        { id: "p3", name: "Gone", color: "#fff", x: 7, y: 8, anchor: { src: "src/Missing.tsx:1:1", n: 0, fx: 0, fy: 0 } },
      ],
    });
    await flush();
    const [ada, bo, gone] = cursors();
    expect(cursors()).toHaveLength(3);
    // Anchored: the middle of #b (110 + 100, 20 + 20), whatever page coordinates the sender had.
    expect(ada!.style.transform).toBe("translate(210px, 40px)");
    expect(ada!.getAttribute("data-anchored")).toBe("true");
    expect(ada!.getAttribute("data-peer-name")).toBe("Ada <b>");
    expect(ada!.textContent).toBe("Ada <b>");
    expect(ada!.querySelector("b")).toBeNull();
    expect(ada!.style.pointerEvents).toBe("none");
    expect(bo!.style.transform).toBe("translate(40px, 50px)");
    // The kit's cursor (#63): the arrow and the name, coloured by the kit from the fixed person set, never inline.
    expect(ada!.className).toBe("k-cursor");
    expect(ada!.querySelector("svg path")!.getAttribute("d")).toBe("M2 1l11 6-5 1.5L6 14z");
    expect(ada!.querySelector("span")!.textContent).toBe("Ada <b>");
    expect(bo!.getAttribute("style")).not.toContain("url");
    expect(bo!.getAttribute("data-person")).toMatch(/^[1-4]$/);
    expect(gone!.getAttribute("data-anchored")).toBe("false");
    expect(gone!.style.transform).toBe("translate(7px, 8px)");

    // The element moves (layout change): the cursor follows it.
    $("b").getBoundingClientRect = () => rect(300, 100, 200, 40);
    window.dispatchEvent(new Event("resize"));
    await flush();
    expect(cursors()[0]!.style.transform).toBe("translate(400px, 120px)");

    // Updating keeps the same node (it eases there: see the motion tests below); an empty list clears them.
    send({ type: "inspa:peer-cursors", cursors: [{ id: "p1", name: "Ada", color: "#D9480F", x: 1, y: 2 }] });
    await flush();
    expect(cursors()).toEqual([ada]);
    expect(ada!.getAttribute("data-anchored")).toBe("false");
    send({ type: "inspa:peer-cursors", cursors: [] });
    await flush();
    expect(cursors()).toHaveLength(0);
  });

  it("colours a peer from the fixed person set, never blue (#63)", () => {
    expect(PERSON_COLOURS).toEqual(["#08875c", "#0e7490", "#7c3aed", "#ab26b8"]);
    expect(personSlot({ id: "x", color: "#0E7490" })).toBe(2);
    expect(personSlot({ id: "x", color: "#AB26B8" })).toBe(4);
    // Any other colour (the legacy Cloud palette starts with a blue) gets a slot from the id: the same for every viewer.
    const slot = personSlot({ id: "user-42", color: "#2B59FF" });
    expect(slot).toBeGreaterThanOrEqual(1);
    expect(slot).toBeLessThanOrEqual(4);
    expect(personSlot({ id: "user-42", color: "" })).toBe(slot);
    const slots = new Set(Array.from({ length: 40 }, (_, i) => personSlot({ id: `u${i}`, color: "" })));
    expect(slots).toEqual(new Set([1, 2, 3, 4]));
    expect(parsePeers([{ id: "a", name: "A", color: "red", x: 0, y: 0 }])[0]!.color).toBe("");
  });

  it("the cursor spring settles on the target without a long tail (500 / 40)", () => {
    expect(CURSOR_SPRING).toEqual({ stiffness: 500, damping: 40 });
    const s = { off: { x: 300, y: -120 }, vel: { x: 0, y: 0 } };
    let frames = 0;
    let overshoot = 0;
    while ((s.off.x !== 0 || s.off.y !== 0) && frames < 200) {
      stepSpring(s, 1 / 60);
      overshoot = Math.min(overshoot, s.off.x);
      frames++;
    }
    expect(s).toEqual({ off: { x: 0, y: 0 }, vel: { x: 0, y: 0 } });
    // About half a second, a slight overshoot at most (damping 40 is just under critical).
    expect(frames).toBeGreaterThan(15);
    expect(frames).toBeLessThan(60);
    expect(overshoot).toBeGreaterThan(-300 * 0.02);
    // A long frame (a busy page) is sub-stepped, so it cannot blow up.
    const t = { off: { x: 100, y: 0 }, vel: { x: 0, y: 0 } };
    stepSpring(t, 1 / 20);
    expect(Math.abs(t.off.x)).toBeLessThan(100);
  });

  describe("cursor motion (docs/polish.md: eased between updates, never teleport)", () => {
    function fakeWin(reduce = false) {
      let queued: ((t: number) => void)[] = [];
      let now = 1000;
      const win = {
        scrollX: 0,
        scrollY: 0,
        addEventListener() {},
        removeEventListener() {},
        matchMedia: (q: string) => ({ matches: reduce && q.includes("reduce") }),
        requestAnimationFrame(fn: (t: number) => void) {
          queued.push(fn);
          return queued.length;
        },
        cancelAnimationFrame() {
          queued = [];
        },
      };
      const frame = () => {
        now += 1000 / 60;
        const fns = queued;
        queued = [];
        for (const fn of fns) fn(now);
        return fns.length;
      };
      return { win: win as unknown as Window & { scrollY: number }, frame, pending: () => queued.length };
    }
    const at = (layer: HTMLElement) => {
      const m = /translate\((-?\d+)px, (-?\d+)px\)/.exec(layer.querySelector<HTMLElement>(".k-cursor")!.style.transform)!;
      return { x: Number(m[1]), y: Number(m[2]) };
    };
    const peer = (x: number, y: number) => [{ id: "p1", name: "Ada", color: "#08875c", x, y }];

    it("appears where it is, then travels to each update on the spring, every frame, and stops", () => {
      const layer = document.createElement("div");
      document.documentElement.append(layer);
      const { win, frame, pending } = fakeWin();
      const presence = createPresence({ doc: document, win, layer, post: () => {}, findStamped: () => null });
      try {
        presence.setPeers(peer(100, 100));
        expect(at(layer)).toEqual({ x: 100, y: 100 });
        expect(pending()).toBe(0);
        expect(layer.querySelector(".k-cursor")!.getAttribute("data-person")).toBe("1");

        presence.setPeers(peer(400, 100));
        expect(at(layer)).toEqual({ x: 100, y: 100 });
        const xs: number[] = [];
        while (frame() && xs.length < 120) xs.push(at(layer).x);
        // Many in-between frames, moving the right way, ending exactly on the update; then no more frames.
        expect(xs.length).toBeGreaterThan(15);
        expect(xs[0]).toBeGreaterThan(100);
        expect(xs[0]).toBeLessThan(200);
        expect(xs.slice(0, 10).every((x, i) => i === 0 || x >= xs[i - 1]!)).toBe(true);
        expect(xs.at(-1)).toBe(400);
        expect(pending()).toBe(0);

        // Scrolling while it travels moves it with the page at once; it still lands on the update.
        presence.setPeers(peer(400, 300));
        frame();
        const before = at(layer);
        win.scrollY = 50;
        presence.render();
        expect(at(layer).y).toBe(before.y - 50);
        while (frame());
        expect(at(layer)).toEqual({ x: 400, y: 250 });

        // The same place again is not a move.
        presence.setPeers(peer(400, 300));
        expect(pending()).toBe(0);
      } finally {
        presence.destroy();
        layer.remove();
      }
    });

    it("jumps under reduced motion", () => {
      const layer = document.createElement("div");
      document.documentElement.append(layer);
      const { win, pending } = fakeWin(true);
      const presence = createPresence({ doc: document, win, layer, post: () => {}, findStamped: () => null });
      try {
        presence.setPeers(peer(100, 100));
        presence.setPeers(peer(400, 120));
        expect(at(layer)).toEqual({ x: 400, y: 120 });
        expect(pending()).toBe(0);
      } finally {
        presence.destroy();
        layer.remove();
      }
    });
  });

  it("caps and validates the peer list", () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, name: "x", color: "#000", x: i, y: 0 }));
    expect(parsePeers(many)).toHaveLength(MAX_PEER_CURSORS);
    expect(parsePeers("nope")).toEqual([]);
    expect(parsePeers([{ id: "", x: 1, y: 1 }, { id: "a", x: "1", y: 1 }, null])).toEqual([]);
  });

  it("drawing 30 anchored cursors stays well inside the 30 ms frame budget", () => {
    const layer = document.createElement("div");
    document.documentElement.append(layer);
    const presence = createPresence({ doc: document, win: window, layer, post: () => {}, findStamped: () => null });
    presence.setPeers(
      Array.from({ length: 30 }, (_, i) => ({
        id: `p${i}`,
        name: `Person ${i}`,
        color: "#2B59FF",
        x: i,
        y: i,
        anchor: { src: "src/T.tsx:5:9", n: i % 2, fx: 0.5, fy: 0.5 },
      })),
    );
    try {
      // The best of a few batches, so a busy CI machine (the whole suite runs in parallel) doesn't fail it.
      const batches = Array.from({ length: 5 }, () => {
        const t0 = performance.now();
        for (let i = 0; i < 4; i++) presence.render();
        return (performance.now() - t0) / 4;
      });
      // The per-frame cost presence adds (one rect read + one transform per cursor), even in happy-dom.
      expect(Math.min(...batches)).toBeLessThan(30);
      expect(layer.querySelectorAll('[data-inspa-overlay="peer-cursor"]')).toHaveLength(30);
    } finally {
      presence.destroy();
      layer.remove();
    }
  });

  describe("a teammate's selection in their colour (#63, the master doc's C08)", () => {
    const boxes = () => [...document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="peer-select"]`)] as HTMLElement[];
    const chips = () => [...document.querySelectorAll(`[${OVERLAY_ATTRIBUTE}="peer-selchip"]`)] as HTMLElement[];

    it("draws .k-sel with no handles on the element, and a 'Name · Component' chip above it", async () => {
      send({
        type: "inspa:peer-selections",
        selections: [
          { id: "maya", name: "Maya", color: "#08875c", src: "src/T.tsx:5:9", n: 1, label: "<StatCard>" },
          { id: "dev", name: "Dev <i>", color: "#2B59FF", src: "src/T.tsx:5:9" },
          { id: "gone", name: "Gone", color: "#0e7490", src: "src/Missing.tsx:1:1", label: "X" },
        ],
      });
      await flush();
      const [maya, dev, gone] = boxes();
      const [mayaChip, devChip, goneChip] = chips();
      expect(maya!.className).toBe("k-sel");
      expect(maya!.children).toHaveLength(0);
      expect(maya!.getAttribute("data-person")).toBe("1");
      expect(maya!.style.pointerEvents).toBe("none");
      // On #b (110, 20, 200 x 40), the second element with that src.
      expect(maya!.style.transform).toBe("translate(110px, 20px)");
      expect([maya!.style.width, maya!.style.height]).toEqual(["200px", "40px"]);
      expect(mayaChip!.className).toBe("k-selchip");
      expect(mayaChip!.textContent).toBe("Maya · StatCard");
      expect(mayaChip!.getAttribute("data-person")).toBe("1");
      // 24 px above the box (a 20 px chip, 4 px clear); #b's top is 20, so no room above: just inside it.
      expect(mayaChip!.style.transform).toBe("translate(110px, 22px)");
      // No n: the first element with the src (#a). A colour outside the set gets a slot, never blue; names stay text.
      expect(dev!.style.transform).toBe("translate(10px, 20px)");
      expect(dev!.getAttribute("data-person")).toMatch(/^[1-4]$/);
      expect(devChip!.textContent).toBe("Dev <i>");
      expect(devChip!.querySelector("i")).toBeNull();
      // Not on this page: not drawn.
      expect(gone!.style.display).toBe("none");
      expect(goneChip!.style.display).toBe("none");
      // Under your own selection and hover: teammates' boxes come first in the layer.
      const layer = maya!.parentElement!;
      const own = layer.querySelector(`[${OVERLAY_ATTRIBUTE}="select"]`)!;
      expect(maya!.compareDocumentPosition(own) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("follows its element through layout changes and re-renders, moves to a new src, and clears", async () => {
      send({ type: "inspa:peer-selections", selections: [{ id: "maya", name: "Maya", color: "#08875c", src: "src/T.tsx:5:9", label: "Card" }] });
      await flush();
      const [box] = boxes();
      $("a").getBoundingClientRect = () => rect(40, 200, 100, 40);
      window.dispatchEvent(new Event("resize"));
      await flush();
      expect(box!.style.transform).toBe("translate(40px, 200px)");
      expect(chips()[0]!.style.transform).toBe("translate(40px, 176px)");

      // Re-rendered (a hot reload): the same src on a new node.
      const fresh = document.createElement("td");
      fresh.setAttribute("data-inspa-src", "src/T.tsx:5:9");
      fresh.getBoundingClientRect = () => rect(60, 300, 80, 30);
      $("a").replaceWith(fresh);
      window.dispatchEvent(new Event("resize"));
      await flush();
      expect(box!.style.transform).toBe("translate(60px, 300px)");

      // Another element: the same node travels there (data-glide, the kit's transition).
      send({ type: "inspa:peer-selections", selections: [{ id: "maya", name: "Maya", color: "#08875c", src: "src/T.tsx:5:9", n: 1, label: "Row" }] });
      await flush();
      expect(boxes()).toEqual([box]);
      expect(box!.style.transform).toBe("translate(110px, 20px)");
      expect(box!.hasAttribute("data-glide")).toBe(true);
      expect(chips()[0]!.hasAttribute("data-glide")).toBe(true);
      expect(chips()[0]!.textContent).toBe("Maya · Row");

      send({ type: "inspa:peer-selections", selections: [] });
      await flush();
      expect(boxes()).toHaveLength(0);
      expect(chips()).toHaveLength(0);
    });

    it("one sent before its element renders is drawn once the element is on the page (#528)", async () => {
      const lookups = vi.spyOn(document, "querySelectorAll");
      const looksFor = (src: string) => lookups.mock.calls.filter(([sel]) => String(sel).includes(src)).length;
      try {
        send({ type: "inspa:peer-selections", selections: [{ id: "maya", name: "Maya", color: "#08875c", src: "src/Later.tsx:3:5", label: "<StatCard>" }] });
        await flush();
        const [box] = boxes();
        expect(box!.style.display).toBe("none");
        // Scroll and resize redraw every frame, but a missing element is not looked up again on each one.
        const before = looksFor("src/Later.tsx:3:5");
        window.dispatchEvent(new Event("resize"));
        await flush();
        window.dispatchEvent(new Event("resize"));
        await flush();
        expect(looksFor("src/Later.tsx:3:5")).toBe(before);
        expect(box!.style.display).toBe("none");

        // The app renders it: no new message, no scroll; the page change alone draws it.
        const later = document.createElement("section");
        later.setAttribute("data-inspa-src", "src/Later.tsx:3:5");
        later.getBoundingClientRect = () => rect(30, 80, 240, 60);
        document.body.append(later);
        await new Promise((r) => setTimeout(r, 0)); // the MutationObserver
        await flush();
        expect(box!.style.display).toBe("block");
        expect(box!.style.transform).toBe("translate(30px, 80px)");
        expect([box!.style.width, box!.style.height]).toEqual(["240px", "60px"]);
        expect(chips()[0]!.textContent).toBe("Maya · StatCard");
        expect(chips()[0]!.style.display).toBe("");

        // Gone again (the app re-renders without it), then back on a new node: hidden, then drawn on the new node.
        later.remove();
        await new Promise((r) => setTimeout(r, 0));
        await flush();
        expect(box!.style.display).toBe("none");
        const again = later.cloneNode() as HTMLElement;
        again.getBoundingClientRect = () => rect(50, 90, 100, 20);
        document.body.append(again);
        await new Promise((r) => setTimeout(r, 0));
        await flush();
        expect(box!.style.display).toBe("block");
        expect(box!.style.transform).toBe("translate(50px, 90px)");
      } finally {
        lookups.mockRestore();
      }
    });

    it("validates and caps the list", () => {
      expect(parseSelections("nope")).toEqual([]);
      expect(parseSelections([{ id: "a" }, { src: "s" }, { id: "", src: "s" }, null])).toEqual([]);
      expect(parseSelections([{ id: "a", name: "A", color: "red", src: "s", n: -1, label: 3 }])).toEqual([{ id: "a", name: "A", color: "", src: "s" }]);
      const many = Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, name: "x", color: "#000", src: "s" }));
      expect(parseSelections(many)).toHaveLength(MAX_PEER_SELECTIONS);
      expect(selectionChipText({ name: "Maya", label: "<StatCard>" })).toBe("Maya · StatCard");
      expect(selectionChipText({ name: "Maya" })).toBe("Maya");
      expect(selectionChipText({ name: "", label: "Card" })).toBe("Card");
    });

    it("destroy removes them", async () => {
      send({ type: "inspa:peer-selections", selections: [{ id: "maya", name: "Maya", color: "#08875c", src: "src/T.tsx:5:9" }] });
      await flush();
      expect(boxes()).toHaveLength(1);
      overlay.destroy();
      expect(boxes()).toHaveLength(0);
      expect(chips()).toHaveLength(0);
      overlay = installOverlay({ post: () => {} });
    });
  });

  it("destroy removes the cursors and stops posting", async () => {
    send({ type: "inspa:watch-pointer", on: true });
    send({ type: "inspa:peer-cursors", cursors: [{ id: "p1", name: "Ada", color: "#000", x: 1, y: 2 }] });
    overlay.destroy();
    move($("a"), 20, 30);
    await flush();
    expect(pointers()).toHaveLength(0);
    expect(cursors()).toHaveLength(0);
    overlay = installOverlay({ post: () => {} });
  });
});
