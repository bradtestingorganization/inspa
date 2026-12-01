// E12 Surfaces (#585): SF-5 tooltip timing and placement, SF-8 drop targets, words and folders, and the surfaces rule
// (one of each kind, Esc closes only the top one, focus goes back to its opener).
import { describe, expect, it, vi } from "vitest";
import { allImages, dropTarget, dropText, droppedFolder, IMAGE_STEP, imageAt, onElement, sameTarget, splitImages } from "./drop.js";
import { createSurfaceStack } from "./stack.js";
import { parseSide, placeTip, tip, TIP_DELAY, TIP_WARM, tipDelay } from "./tips.js";

describe("SF-5 tooltip timing", () => {
  it("waits 500 ms for the first tooltip", () => {
    expect(TIP_DELAY).toBe(500);
    expect(tipDelay(10_000, null)).toBe(500);
  });
  it("shows at once while moving along a toolbar, and waits again after a pause", () => {
    expect(tipDelay(10_000, 10_000 - 50)).toBe(0);
    expect(tipDelay(10_000, 10_000 - TIP_WARM)).toBe(0);
    expect(tipDelay(10_000, 10_000 - TIP_WARM - 1)).toBe(500);
  });
});

describe("SF-5 tooltip placement", () => {
  const view = { width: 1440, height: 900 };
  const size = { width: 80, height: 26 };
  it("goes below a control in the top half (the islands), 8 px off, centred on it", () => {
    const at = placeTip({ left: 100, top: 12, width: 40, height: 40 }, size, view);
    expect(at).toEqual({ side: "below", left: 80, top: 60 });
  });
  it("goes above a control in the bottom half (the composer), 8 px off", () => {
    const at = placeTip({ left: 600, top: 840, width: 40, height: 40 }, size, view);
    expect(at).toEqual({ side: "above", left: 580, top: 806 });
  });
  it("goes to the right when the control asks (a vertical rail), centred on it", () => {
    const at = placeTip({ left: 12, top: 300, width: 32, height: 32 }, size, view, "right");
    expect(at).toEqual({ side: "right", left: 52, top: 303 });
  });
  it("stays 8 px inside the window at its edges", () => {
    expect(placeTip({ left: 0, top: 12, width: 20, height: 40 }, size, view).left).toBe(8);
    expect(placeTip({ left: 1430, top: 12, width: 20, height: 40 }, size, view).left).toBe(1440 - 8 - 80);
  });
  it("reads only the sides it knows", () => {
    expect(parseSide("right")).toBe("right");
    expect(parseSide("left")).toBeNull();
    expect(parseSide(null)).toBeNull();
  });
  it("tip() gives a control its name and key, and leaves out a missing key", () => {
    expect(tip("History", "⇧H")).toEqual({ "data-tip": "History", "data-tip-key": "⇧H" });
    expect(tip("Share this project")).toEqual({ "data-tip": "Share this project" });
    expect(tip("Layers", "L", "right")).toEqual({ "data-tip": "Layers", "data-tip-key": "L", "data-tip-side": "right" });
  });
});

/** A stand-in element: `closest` answers for the selectors it is inside. */
function el(inside: Record<string, Record<string, string> | true>): Element {
  return {
    closest: (sel: string) => {
      const hit = inside[sel];
      if (!hit) return null;
      const attrs = hit === true ? {} : hit;
      return { getAttribute: (n: string) => attrs[n] ?? null };
    },
  } as unknown as Element;
}

describe("SF-8 drop target and words", () => {
  it("over the composer: attaches to the prompt", () => {
    const t = dropTarget(el({ '[data-testid="composer"]': true }));
    expect(t).toEqual({ kind: "composer" });
    expect(dropText(t)).toEqual({ where: "Drop on the composer", does: "to attach to your prompt" });
  });
  it("over a frame: names it and attaches as a reference", () => {
    const t = dropTarget(el({ "[data-frame]": { "data-frame-name": "Invoices" } }));
    expect(t).toEqual({ kind: "element", name: "Invoices" });
    expect(dropText(t)).toEqual({ where: "Drop on Invoices", does: "to attach as a reference" });
  });
  it("over a frame: carries its id, so the box covers it and the drop targets it", () => {
    const t = dropTarget(el({ "[data-frame]": { "data-frame": "f1", "data-frame-name": "Invoices" } }));
    expect(t).toEqual({ kind: "element", name: "Invoices", frame: "f1" });
  });
  it("the same frame is the same target; another frame, or the canvas, is not", () => {
    const a = { kind: "element", name: "Invoices", frame: "f1" } as const;
    expect(sameTarget(a, { ...a })).toBe(true);
    expect(sameTarget(a, { ...a, frame: "f2" })).toBe(false);
    expect(sameTarget(a, { kind: "canvas" })).toBe(false);
    expect(sameTarget({ kind: "canvas" }, { kind: "canvas" })).toBe(true);
  });
  it("over a frame: narrows to the element under the pointer, named as the code names it", () => {
    const frame = { kind: "element", name: "Invoices", frame: "f1" } as const;
    const table = { frameId: "f1", src: "Table.tsx:1:1", nth: 0, box: { x: 0, y: 0, width: 400, height: 200 }, name: "InvoiceTable", isComponent: true };
    const t = onElement(frame, table);
    expect(t).toEqual({ kind: "element", name: "InvoiceTable", frame: "f1", el: table });
    expect(dropText(t)).toEqual({ where: "Drop on InvoiceTable", does: "to attach as a reference" });
    // No element there yet (the frame's boxes not in), one on another frame, or no frame: the frame stays the target.
    expect(onElement(frame, null)).toBe(frame);
    expect(onElement(frame, { ...table, frameId: "f2" })).toBe(frame);
    expect(onElement({ kind: "canvas" }, table)).toEqual({ kind: "canvas" });
    // Moving within the element is the same target (nothing re-renders); another element, or the frame, is not.
    expect(sameTarget(t, onElement(frame, { ...table, box: { ...table.box } }))).toBe(true);
    expect(sameTarget(t, onElement(frame, { ...table, nth: 1 }))).toBe(false);
    expect(sameTarget(t, { ...frame, name: "InvoiceTable" })).toBe(false);
  });
  it("over a frame with no name attribute: its label's name", () => {
    expect(dropTarget(el({ "[data-frame]": { "aria-label": "Invoices, /invoices" } }))).toEqual({ kind: "element", name: "Invoices" });
  });
  it("over a frame named only by its route: this screen, not a slash", () => {
    expect(dropTarget(el({ "[data-frame]": { "data-frame-name": "/" } }))).toEqual({ kind: "element", name: "this screen" });
    expect(dropTarget(el({ "[data-frame]": { "data-frame-name": "" } }))).toEqual({ kind: "element", name: "this screen" });
  });
  it("over empty canvas, or nothing: the canvas, and says a folder opens as a project", () => {
    expect(dropTarget(el({}))).toEqual({ kind: "canvas" });
    expect(dropTarget(null)).toEqual({ kind: "canvas" });
    expect(dropText({ kind: "canvas" }).does).toContain("a folder opens as a project");
  });
  it("no git words in any of its lines (Decisions, 29 Nov)", () => {
    const words = [dropText({ kind: "composer" }), dropText({ kind: "canvas" }), dropText({ kind: "element", name: "X" })]
      .flatMap((t) => [t.where, t.does])
      .join(" ");
    expect(words).not.toMatch(/\b(commit|branch|PR|pull|push|main|merge)\b/i);
  });
});

describe("SF-8 image notes", () => {
  it("says a drop of images on empty canvas makes an image note; elsewhere it says what it always did", () => {
    expect(dropText({ kind: "canvas" }, true)).toEqual({ where: "Drop on the canvas", does: "to make an image note" });
    expect(dropText({ kind: "element", name: "Invoices" }, true).does).toBe("to attach as a reference");
    expect(dropText({ kind: "composer" }, true).does).toBe("to attach to your prompt");
  });
  it("counts as images only when every dragged item is a PNG, JPEG, WebP or GIF file", () => {
    expect(
      allImages([
        { kind: "file", type: "image/png" },
        { kind: "file", type: "image/jpeg" },
      ]),
    ).toBe(true);
    expect(
      allImages([
        { kind: "file", type: "image/png" },
        { kind: "file", type: "application/pdf" },
      ]),
    ).toBe(false);
    expect(allImages([{ kind: "file", type: "image/svg+xml" }])).toBe(false);
    expect(allImages([{ kind: "string", type: "image/png" }])).toBe(false);
    expect(allImages([])).toBe(false);
    expect(allImages(null)).toBe(false);
  });
  it("splits a drop into the images and the rest, and steps each image off the last", () => {
    const png = { type: "image/png", name: "a.png" };
    const pdf = { type: "application/pdf", name: "b.pdf" };
    const gif = { type: "image/gif", name: "c.gif" };
    expect(splitImages([png, pdf, gif])).toEqual({ images: [png, gif], others: [pdf] });
    expect(imageAt({ x: 10.4, y: 20 }, 0)).toEqual({ x: 10, y: 20 });
    expect(imageAt({ x: 10, y: 20 }, 2)).toEqual({ x: 10 + 2 * IMAGE_STEP, y: 20 + 2 * IMAGE_STEP });
  });
  it("no git words in the image note's line", () => {
    const t = dropText({ kind: "canvas" }, true);
    expect(`${t.where} ${t.does}`).not.toMatch(/\b(commit|branch|PR|pull|push|main|merge)\b/i);
  });
});

describe("SF-8 dropped folders", () => {
  const file = (name: string, path?: string) => ({ name, ...(path ? { path } : {}) }) as File & { path?: string };
  it("finds a folder among the items, with its path when the host's File has one", () => {
    const items = [
      { kind: "file", webkitGetAsEntry: () => ({ isDirectory: false }), getAsFile: () => file("a.png") },
      { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true, name: "invoices" }), getAsFile: () => file("invoices", "/work/invoices") },
    ];
    expect(droppedFolder(items)).toEqual({ name: "invoices", path: "/work/invoices" });
  });
  it("gives just the name in a browser", () => {
    const items = [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: true, name: "invoices" }), getAsFile: () => file("invoices") }];
    expect(droppedFolder(items)).toEqual({ name: "invoices" });
  });
  it("is null for files only, strings, or nothing", () => {
    expect(droppedFolder([{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: false }), getAsFile: () => file("a.png") }])).toBeNull();
    expect(droppedFolder([{ kind: "string" }])).toBeNull();
    expect(droppedFolder(null)).toBeNull();
  });
});

describe("the surfaces rule", () => {
  it("one of each kind: a second popover replaces the first and keeps its opener", () => {
    const s = createSurfaceStack();
    const opener = { focus: vi.fn() };
    s.open("popover", "history", opener);
    s.open("popover", "share");
    expect(s.get("popover")?.value).toBe("share");
    expect(s.get("popover")?.opener).toBe(opener);
  });
  it("Esc closes only the top surface and focus goes back to its opener", () => {
    const s = createSurfaceStack();
    const a = { focus: vi.fn() };
    const b = { focus: vi.fn() };
    s.open("popover", "history", a);
    s.open("menu", "canvas", b);
    expect(s.closeTop()?.kind).toBe("menu");
    expect(b.focus).toHaveBeenCalledOnce();
    expect(a.focus).not.toHaveBeenCalled();
    expect(s.top()?.kind).toBe("popover");
  });
});
