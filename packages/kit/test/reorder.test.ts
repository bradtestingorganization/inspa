// @vitest-environment jsdom
// Drag to reorder (#298, master doc › Polish › POL-Motion › "Drag to reorder"): the lifted item follows the pointer
// with no transition, the neighbours FLIP into their new slots over 180 ms with --ease-out on transform only, Esc
// puts everything back, the drop and ⌥↑ / ⌥↓ call onMove. jsdom has no layout and no Web Animations: rects and
// animate() are mocked. reorder.css is parsed: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ease } from "../motion.js";
import { createReorder, REORDER_MS } from "../reorder.js";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(kit, "reorder.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type Call = { keyframes: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean };
const H = 30;

/** A list of `n` 30 px rows at top 0, 30, 60 ..., each with a mocked rect and a recording animate(). */
function setup(n = 3, opts: { reducedMotion?: boolean } = {}) {
  const list = document.createElement("ul");
  const calls = new Map<HTMLElement, Call[]>();
  for (let i = 0; i < n; i++) {
    const li = document.createElement("li");
    li.textContent = `item ${i + 1}`;
    li.tabIndex = 0;
    // Where the row is drawn: its slot, plus the translate reorder.js wrote on it (a real rect includes it).
    li.getBoundingClientRect = () => {
      const top = i * H + Number(/translate\(0px, (-?[\d.]+)px\)/.exec(li.style.transform)?.[1] ?? 0);
      return { left: 0, top, width: 200, height: H, right: 200, bottom: top + H, x: 0, y: top, toJSON() {} } as DOMRect;
    };
    const mine: Call[] = [];
    calls.set(li, mine);
    li.animate = ((keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
      const call = { keyframes, options, cancelled: false };
      mine.push(call);
      return { cancel: () => void (call.cancelled = true), finished: Promise.resolve(), onfinish: null } as unknown as Animation;
    }) as HTMLElement["animate"];
    list.append(li);
  }
  document.body.append(list);
  const moves: [number, number][] = [];
  const r = createReorder(list, { onMove: (from, to) => void moves.push([from, to]), reducedMotion: opts.reducedMotion ?? false });
  const items = Array.from(list.children) as HTMLElement[];
  return { list, items, calls, moves, destroy: r.destroy };
}

function pointer(target: EventTarget, type: string, clientY: number, init: { button?: number; pointerId?: number } = {}) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientY, button: init.button ?? 0 });
  Object.defineProperty(e, "pointerId", { value: init.pointerId ?? 1 });
  target.dispatchEvent(e);
}
const frame = () => new Promise((r) => setTimeout(r, 40));

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  document.body.innerHTML = "";
});

describe("createReorder (#298)", () => {
  it("is POL-Motion's 180 ms", () => {
    expect(REORDER_MS).toBe(180);
  });

  it("dragging item 1 past item 2 animates only item 2's transform, 180 ms on --ease-out; the lifted item follows with no transition", () => {
    const { list, items, calls, destroy } = setup();
    cleanup = destroy;
    const [one, two, three] = items as [HTMLElement, HTMLElement, HTMLElement];
    pointer(one, "pointerdown", 15);
    pointer(window, "pointermove", 20);
    expect(one.hasAttribute("data-lifted")).toBe(true);
    expect(one.style.transition).toBe("none");
    expect(one.style.transform).toBe("translate(0px, 5px)");
    expect(list.hasAttribute("data-reordering")).toBe(true);
    expect(list.style.getPropertyValue("--reorder-gap")).toBe("30px");
    expect(calls.get(two)).toHaveLength(0);

    // Item 1's centre (15 + 20 = 35) is not yet past item 2's (45): nothing makes room.
    pointer(window, "pointermove", 35);
    expect(calls.get(two)).toHaveLength(0);
    // Past it (15 + 35 = 50 > 45): item 2 slides up into item 1's slot.
    pointer(window, "pointermove", 50);
    expect(one.style.transform).toBe("translate(0px, 35px)");
    expect(calls.get(one)).toHaveLength(0);
    expect(calls.get(three)).toHaveLength(0);
    const twoCalls = calls.get(two)!;
    expect(twoCalls).toHaveLength(1);
    const { keyframes, options } = twoCalls[0]!;
    for (const k of keyframes) expect(Object.keys(k)).toEqual(["transform"]);
    expect(keyframes.map((k) => k.transform)).toEqual(["none", "translate(0px, -30px)"]);
    expect(options.duration).toBe(180);
    expect(options.easing).toBe(ease.out);
    expect(two.style.transform).toBe("translate(0px, -30px)");
    // More moves inside the same slot animate nothing new.
    pointer(window, "pointermove", 55);
    expect(twoCalls).toHaveLength(1);
  });

  it("the drop calls onMove(from, to), then every item FLIPs from where it was drawn and the lift ends", async () => {
    const { list, items, moves, calls, destroy } = setup();
    cleanup = destroy;
    const [one, two] = items as [HTMLElement, HTMLElement];
    pointer(one, "pointerdown", 15);
    pointer(window, "pointermove", 50);
    pointer(window, "pointerup", 50);
    expect(moves).toEqual([[0, 1]]);
    await frame();
    await frame();
    expect(one.hasAttribute("data-lifted")).toBe(false);
    expect(list.hasAttribute("data-reordering")).toBe(false);
    expect(one.style.transform).toBe("");
    expect(two.style.transform).toBe("");
    // The caller did not reorder its DOM here, so each row settles back from where it was drawn into its slot.
    const settle = calls.get(one)!.at(-1)!;
    expect(settle.keyframes.map((k) => k.transform)).toEqual(["translate(0px, 35px)", "none"]);
    expect(settle.options).toMatchObject({ duration: 180, easing: ease.out });
    expect(
      calls
        .get(two)!
        .at(-1)!
        .keyframes.map((k) => k.transform),
    ).toEqual(["translate(0px, -30px)", "none"]);
  });

  it("Esc cancels: no onMove, the order and every transform are back where they were", async () => {
    const { list, items, moves, destroy } = setup();
    cleanup = destroy;
    const [one, two] = items as [HTMLElement, HTMLElement];
    pointer(one, "pointerdown", 15);
    pointer(window, "pointermove", 50);
    expect(two.style.transform).toBe("translate(0px, -30px)");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    pointer(window, "pointerup", 50);
    expect(moves).toEqual([]);
    await frame();
    await frame();
    expect(Array.from(list.children)).toEqual(items);
    for (const it of items) expect(it.style.transform).toBe("");
    expect(one.hasAttribute("data-lifted")).toBe(false);
  });

  it("a second drag started while the drop still settles keeps its lift", async () => {
    const { list, items, destroy } = setup();
    cleanup = destroy;
    const [one] = items as [HTMLElement];
    pointer(one, "pointerdown", 15);
    pointer(window, "pointermove", 50);
    pointer(window, "pointerup", 50);
    pointer(one, "pointerdown", 15);
    pointer(window, "pointermove", 25);
    await frame();
    await frame();
    expect(one.hasAttribute("data-lifted")).toBe(true);
    expect(list.hasAttribute("data-reordering")).toBe(true);
    expect(one.style.transform).toBe("translate(0px, 10px)");
  });

  it("a press that does not travel is a click, not a drag", () => {
    const { items, moves, destroy } = setup();
    cleanup = destroy;
    pointer(items[0]!, "pointerdown", 15);
    pointer(window, "pointermove", 16);
    pointer(window, "pointerup", 16);
    expect(items[0]!.hasAttribute("data-lifted")).toBe(false);
    expect(moves).toEqual([]);
  });

  it("under reduced motion the neighbours jump to their slots with no animation; the dragged item still follows", () => {
    const { items, calls, destroy } = setup(3, { reducedMotion: true });
    cleanup = destroy;
    const [one, two] = items as [HTMLElement, HTMLElement];
    pointer(one, "pointerdown", 15);
    pointer(window, "pointermove", 50);
    expect(one.style.transform).toBe("translate(0px, 35px)");
    expect(two.style.transform).toBe("translate(0px, -30px)");
    for (const c of calls.values()) expect(c).toHaveLength(0);
  });

  it("⌥↓ on a focused item calls onMove(0, 1) and announces the new position politely; ⌥↑ moves it back up", async () => {
    const { items, moves, destroy } = setup();
    cleanup = destroy;
    items[0]!.focus();
    items[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true }));
    expect(moves).toEqual([[0, 1]]);
    await frame();
    const live = document.querySelector("[data-reorder-live]")!;
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.getAttribute("role")).toBe("status");
    expect(live.textContent).toBe("Moved to position 2 of 3.");
    items[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true }));
    expect(moves).toEqual([
      [0, 1],
      [1, 0],
    ]);
    // No ⌥, or off the end of the list: nothing moves.
    items[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    items[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true }));
    expect(moves).toHaveLength(2);
  });

  it("after Esc, releasing over the same row sends it no click; the next press-and-release is a click again (#375)", async () => {
    const { items, destroy } = setup();
    cleanup = destroy;
    const [one] = items as [HTMLElement];
    let clicks = 0;
    one.addEventListener("click", () => void clicks++);
    pointer(one, "pointerdown", 15);
    pointer(window, "pointermove", 50);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    // The button stays down past the old 0 ms guard.
    await frame();
    pointer(one, "pointerup", 15);
    one.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(clicks).toBe(0);
    await frame();
    pointer(one, "pointerdown", 15);
    pointer(one, "pointerup", 15);
    one.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(clicks).toBe(1);
  });

  it("a drop swallows the click that follows its release, and only that one", async () => {
    const { items, destroy } = setup();
    cleanup = destroy;
    const [one] = items as [HTMLElement];
    let clicks = 0;
    one.addEventListener("click", () => void clicks++);
    pointer(one, "pointerdown", 15);
    pointer(window, "pointermove", 50);
    pointer(window, "pointerup", 50);
    one.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(clicks).toBe(0);
    await frame();
    one.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(clicks).toBe(1);
  });

  it("marks the list with its axis, for reorder.css's touch-action", () => {
    const { list, destroy } = setup();
    cleanup = destroy;
    expect(list.getAttribute("data-reorder")).toBe("y");
    const row = document.createElement("div");
    document.body.append(row);
    const r = createReorder(row, { onMove: () => {}, axis: "x" });
    expect(row.getAttribute("data-reorder")).toBe("x");
    r.destroy();
  });

  it("reducedMotion: false animates the neighbours for 180 ms with reorder.css loaded (#375)", () => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    try {
      const { items, calls, destroy } = setup(3, { reducedMotion: false });
      cleanup = destroy;
      pointer(items[0]!, "pointerdown", 15);
      pointer(window, "pointermove", 50);
      expect(calls.get(items[1]!)?.[0]?.options.duration).toBe(REORDER_MS);
    } finally {
      style.remove();
    }
  });

  it("destroy removes the live region and stops listening", () => {
    const { list, items, moves, destroy } = setup();
    destroy();
    expect(document.querySelector("[data-reorder-live]")).toBeNull();
    expect(list.hasAttribute("data-reorder")).toBe(false);
    items[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }));
    expect(moves).toEqual([]);
  });
});

describe("reorder.css (#298)", () => {
  /** The declarations of the rule whose selector is exactly `selector`, outside any at-rule. */
  const rule = (selector: string) => {
    const m = new RegExp(`(?:^|})\\s*${selector.replace(/[[\]():*>="]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css);
    return m?.[1] ?? "";
  };

  it("lifts [data-lifted] on var(--sh-2), above its neighbours, grabbing, with no transition", () => {
    const lifted = rule("[data-lifted]");
    expect(lifted).toMatch(/box-shadow:\s*var\(--sh-2\)/);
    expect(lifted).toMatch(/z-index:\s*[1-9]/);
    expect(lifted).toMatch(/cursor:\s*grabbing/);
    expect(lifted).toMatch(/transition:\s*none/);
  });

  it("names POL-Motion's 180 ms as --reorder-dur and leaves reduced motion to reorder.js (no media query, #375)", () => {
    expect(rule("[data-reorder]")).toMatch(/--reorder-dur:\s*180ms/);
    expect(css).not.toMatch(/prefers-reduced-motion/);
  });

  it("items keep only the cross-axis pan, so touch and pen drags are not taken by the browser (#375)", () => {
    expect(rule('[data-reorder="y"] > *')).toMatch(/touch-action:\s*pan-x\s*;/);
    expect(rule('[data-reorder="x"] > *')).toMatch(/touch-action:\s*pan-y\s*;/);
    expect(css).not.toMatch(/pan-x pan-y/);
  });

  it("the lift's position: relative has no specificity, so an absolutely positioned item stays absolute (#375)", () => {
    expect(rule("[data-lifted]")).not.toMatch(/position/);
    expect(rule(":where([data-lifted])")).toMatch(/position:\s*relative/);
  });

  it("transitions nothing on width, height, top or left, and uses no literal colour", () => {
    for (const m of css.matchAll(/transition(?:-property)?\s*:\s*([^;]+);/g)) {
      expect(m[1]).not.toMatch(/\b(width|height|top|left|all)\b/);
    }
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
