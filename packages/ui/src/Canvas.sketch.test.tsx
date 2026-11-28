import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import { OUTLINE_PREFS_KEY } from "./CanvasOutline.js";
import { defaultDoc, type WorkspaceDoc } from "./canvasModel.js";
import { SKETCH_SIZE, SKETCH_START } from "./sketchCanvasModel.js";
import type { SketchAttachment } from "./sketchImage.js";
import { ViewScope } from "./stores/viewStore.js";

/** Drawing on the empty canvas (Ink v8, H3): the Pen, sketches in Scratch, ⌘Z, Esc, Draft and Build. */
function Harness({ onSave, onBuild, initial }: { onSave: (d: WorkspaceDoc) => void; onBuild?: (prompt: string, name?: string, sketch?: SketchAttachment) => void; initial?: WorkspaceDoc }) {
  const [doc, setDoc] = useState(initial ?? defaultDoc());
  return (
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas
        appUrl="http://localhost:5173/"
        doc={doc}
        onChange={(d) => {
          setDoc(d);
          onSave(d);
        }}
        routes={[]}
        onOpen={() => undefined}
        {...(onBuild ? { onBuild, canNewScreen: true } : {})}
      />
    </ViewScope>
  );
}

afterEach(cleanup);
afterEach(() => vi.restoreAllMocks());

/** jsdom has no 2D canvas: one that takes every call, and a PNG it "made", so the sketch's picture can be drawn here. */
const PNG = "iVBORw0KGgoAAAANSUhEUg==";
function fakeCanvas() {
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : () => undefined),
    set: (t, k: string, v) => ((t[k] = v), true),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ctx) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(() => `data:image/png;base64,${PNG}`);
}
beforeEach(() => window.localStorage.removeItem(OUTLINE_PREFS_KEY));

// jsdom has no PointerEvent, so Testing Library would fire plain Events without clientX/shiftKey.
class TestPointerEvent extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
  }
}
const hadPointerEvent = "PointerEvent" in window;
beforeAll(() => {
  if (!hadPointerEvent) (window as unknown as { PointerEvent: unknown }).PointerEvent = TestPointerEvent;
});
afterAll(() => {
  if (!hadPointerEvent) delete (window as unknown as { PointerEvent?: unknown }).PointerEvent;
});

const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.lastCall![0] as WorkspaceDoc;
/** A drag with the pointer, in client px (the camera is at 0, 0, zoom 0.5: canvas px are twice these). */
function drag(from: Element, a: [number, number], b: [number, number]) {
  fireEvent.pointerDown(from, { button: 0, clientX: a[0], clientY: a[1] });
  fireEvent.pointerMove(window, { clientX: (a[0] + b[0]) / 2, clientY: (a[1] + b[1]) / 2 });
  fireEvent.pointerMove(window, { clientX: b[0], clientY: b[1] });
  fireEvent.pointerUp(window, { clientX: b[0], clientY: b[1] });
}

describe("drawing on the empty canvas (H3)", () => {
  it("P turns the Pen on; a drag on empty canvas makes a sketch in Scratch around it, with the stroke in it", () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    const pen = screen.getByTestId("canvas-sketch");
    expect(pen.getAttribute("aria-pressed")).toBe("false");
    fireEvent.keyDown(window, { key: "p" });
    expect(pen.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("sketch-bar")).toBeTruthy();
    expect(screen.getByTestId("canvas-space").dataset.sketching).toBe("pen");

    const space = screen.getByTestId("canvas-space");
    fireEvent.pointerDown(space, { button: 0, clientX: 1000, clientY: 600 });
    fireEvent.pointerMove(window, { clientX: 1050, clientY: 620 });
    // While drawing, the stroke is drawn in canvas coordinates; nothing is saved yet.
    expect(screen.getByTestId("sketch-live")).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.pointerMove(window, { clientX: 1100, clientY: 650 });
    fireEvent.pointerUp(window, { clientX: 1100, clientY: 650 });
    expect(screen.queryByTestId("sketch-live")).toBeNull();

    const saved = last(onSave);
    expect(saved.screens).toHaveLength(1);
    const s = saved.scratch![0]!;
    expect(s).toMatchObject({ kind: "sketch", name: "Sketch 1", x: 2000 - SKETCH_START.x, y: 1200 - SKETCH_START.y, ...SKETCH_SIZE });
    expect(s.marks).toEqual([{ kind: "pen", points: [{ x: SKETCH_START.x, y: SKETCH_START.y }, { x: SKETCH_START.x + 100, y: SKETCH_START.y + 40 }, { x: SKETCH_START.x + 200, y: SKETCH_START.y + 100 }] }]);
    const frame = screen.getByTestId("canvas-sketch-frame");
    expect(frame.dataset.marks).toBe("1");
    expect(frame.textContent).toContain("Sketch · 1 mark");
    // It is listed in Scratch, not in the repo.
    expect(screen.getByTestId("outline-scratch").textContent).toContain("1");
    expect(screen.getByRole("list", { name: "Scratch" }).textContent).toContain("Sketch 1");
  });

  it("marks inside a sketch belong to it; 1–4 pick the mark; ⌘Z takes the last one back; Esc leaves the Pen", () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    fireEvent.click(screen.getByTestId("canvas-sketch"));
    drag(screen.getByTestId("canvas-space"), [1000, 600], [1100, 650]);
    // Box (2): a drag on the sketch's paper.
    fireEvent.keyDown(window, { key: "2" });
    expect(screen.getByRole("button", { name: "Box" }).getAttribute("aria-pressed")).toBe("true");
    const paper = screen.getByTestId("canvas-sketch-frame").querySelector("[data-sketch-body]")!;
    drag(paper, [950, 700], [1250, 900]);
    let s = last(onSave).scratch!;
    expect(s).toHaveLength(1);
    expect(s[0]!.marks![1]).toEqual({ kind: "box", x: 1900 - s[0]!.x, y: 1400 - s[0]!.y, w: 600, h: 400 });
    expect(screen.getByTestId("sketch-hint").textContent).toContain("1 box becomes a block");
    // Arrow (3), on empty canvas just past the sketch's edge: it still goes in the sketch.
    fireEvent.keyDown(window, { key: "3" });
    drag(screen.getByTestId("canvas-space"), [1000 - SKETCH_START.x / 2 - 10, 700], [1000, 700]);
    s = last(onSave).scratch!;
    expect(s).toHaveLength(1);
    expect(s[0]!.marks!.map((m) => m.kind)).toEqual(["pen", "box", "arrow"]);
    // The sketch grew left to hold the arrow's tail, and kept its marks where they were on the canvas.
    expect(s[0]!.x).toBeLessThan(2000 - SKETCH_START.x);

    fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(last(onSave).scratch![0]!.marks!.map((m) => m.kind)).toEqual(["pen", "box"]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("sketch-bar")).toBeNull();
    expect(screen.getByTestId("canvas-sketch").getAttribute("aria-pressed")).toBe("false");
    // With the Pen off, a drag on empty canvas pans again: nothing is drawn.
    const before = onSave.mock.calls.length;
    drag(screen.getByTestId("canvas-space"), [100, 1500], [300, 1600]);
    expect(onSave.mock.calls.length).toBe(before);
  });

  it("Note (4) types a note where you click; a click is not a mark", () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    fireEvent.keyDown(window, { key: "p" });
    // A click without a drag draws nothing.
    drag(screen.getByTestId("canvas-space"), [1000, 600], [1000, 600]);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "4" });
    fireEvent.pointerDown(screen.getByTestId("canvas-space"), { button: 0, clientX: 1000, clientY: 600 });
    const input = screen.getByTestId("sketch-note-input");
    fireEvent.change(input, { target: { value: "a table of invoices" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const s = last(onSave).scratch![0]!;
    expect(s.marks).toEqual([{ kind: "note", at: { x: SKETCH_START.x, y: SKETCH_START.y }, text: "a table of invoices" }]);
    expect(screen.getByTestId("sketch-note").textContent).toBe("a table of invoices");
  });

  it("Draft turns the closed shapes into a draft's blocks; Build sends the sketch, and its picture, to the agent and takes it off the canvas", async () => {
    fakeCanvas();
    const onSave = vi.fn();
    const onBuild = vi.fn();
    render(<Harness onSave={onSave} onBuild={onBuild} />);
    fireEvent.keyDown(window, { key: "p" });
    fireEvent.keyDown(window, { key: "2" });
    drag(screen.getByTestId("canvas-space"), [1000, 600], [1500, 700]);
    fireEvent.keyDown(window, { key: "4" });
    fireEvent.pointerDown(screen.getByTestId("canvas-sketch-frame").querySelector("[data-sketch-body]")!, { button: 0, clientX: 1010, clientY: 610 });
    const input = screen.getByTestId("sketch-note-input");
    fireEvent.change(input, { target: { value: "header" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(window, { key: "Escape" });

    // Beside Build, a thumbnail of what it sends, once the sketch has been still for a moment.
    const thumb = await screen.findByTestId("sketch-thumb");
    expect(thumb.querySelector("img")!.getAttribute("src")).toBe(`data:image/png;base64,${PNG}`);
    expect(thumb.getAttribute("title")).toMatch(/1 numbered block/);

    fireEvent.click(screen.getByTestId("sketch-build"));
    await waitFor(() => expect(onBuild).toHaveBeenCalledTimes(1));
    const [prompt, name, sketch] = onBuild.mock.lastCall as [string, string, SketchAttachment];
    expect(name).toBe("Sketch 1");
    expect(prompt).toMatch(/^Sketch 1: a new screen with, from top to bottom: header\. .*block 1 at /);
    expect(sketch.image).toMatchObject({ mediaType: "image/png", data: PNG, name: "sketch-1.png" });
    expect(sketch.blocks).toEqual([expect.objectContaining({ n: 1, label: "header" })]);
    expect(screen.queryByTestId("canvas-sketch-frame")).toBeNull();
    expect(last(onSave).scratch).toBeUndefined();

    // Undo brings it back; Draft makes it a draft with one block named "header".
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    fireEvent.click(screen.getByTestId("sketch-to-draft"));
    const d = last(onSave).scratch![0]!;
    expect(d.kind).toBe("draft");
    expect(d.blocks!.map((b) => b.label)).toEqual(["header"]);
    expect(screen.queryByTestId("canvas-sketch-frame")).toBeNull();
    expect(screen.getAllByTestId("scratch-block")).toHaveLength(1);
  });

  it("Build still sends the words where the sketch can't be drawn (no 2D canvas)", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => null) as never);
    const onBuild = vi.fn();
    render(<Harness onSave={vi.fn()} onBuild={onBuild} />);
    fireEvent.keyDown(window, { key: "p" });
    fireEvent.keyDown(window, { key: "2" });
    drag(screen.getByTestId("canvas-space"), [1000, 600], [1500, 700]);
    fireEvent.click(screen.getByTestId("sketch-build"));
    await waitFor(() => expect(onBuild).toHaveBeenCalledTimes(1));
    expect(onBuild.mock.lastCall![2]).toBeUndefined();
    expect(screen.queryByTestId("sketch-thumb")).toBeNull();
  });

  it("Delete removes a sketch; a stroke that starts on a screen is left to the screen", () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    fireEvent.click(screen.getByTestId("canvas-sketch"));
    drag(screen.getAllByTestId("canvas-screen")[0]!, [100, 100], [300, 200]);
    expect(onSave).not.toHaveBeenCalled();
    drag(screen.getByTestId("canvas-space"), [1000, 600], [1100, 650]);
    fireEvent.click(screen.getByTestId("sketch-delete"));
    expect(last(onSave).scratch).toBeUndefined();
    expect(screen.queryByTestId("canvas-sketch-frame")).toBeNull();
  });
});
