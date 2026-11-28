// @vitest-environment happy-dom
// Live presence (#739): the overlay posts the pointer (anchored to stamped elements) and draws peers' cursors.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OVERLAY_ATTRIBUTE, installOverlay, type OverlayHandle } from "../src/overlay/client.js";
import { anchorFor, createPresence, parsePeers, resolveAnchor, MAX_PEER_CURSORS } from "../src/overlay/presence.js";
import type { OverlayToUiMessage } from "../src/overlay/protocol.js";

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
    expect((bo!.lastChild as HTMLElement).style.background).not.toContain("url");
    expect(gone!.getAttribute("data-anchored")).toBe("false");
    expect(gone!.style.transform).toBe("translate(7px, 8px)");

    // The element moves (layout change): the cursor follows it.
    $("b").getBoundingClientRect = () => rect(300, 100, 200, 40);
    window.dispatchEvent(new Event("resize"));
    await flush();
    expect(cursors()[0]!.style.transform).toBe("translate(400px, 120px)");

    // Updating keeps the same node; an empty list clears them.
    send({ type: "inspa:peer-cursors", cursors: [{ id: "p1", name: "Ada", color: "#D9480F", x: 1, y: 2 }] });
    await flush();
    expect(cursors()).toEqual([ada]);
    expect(ada!.style.transform).toBe("translate(1px, 2px)");
    send({ type: "inspa:peer-cursors", cursors: [] });
    await flush();
    expect(cursors()).toHaveLength(0);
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
      Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, name: `Person ${i}`, color: "#2B59FF", x: i, y: i, anchor: { src: "src/T.tsx:5:9", n: i % 2, fx: 0.5, fy: 0.5 } })),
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
