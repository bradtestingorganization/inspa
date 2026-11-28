import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import { OUTLINE_PREFS_KEY } from "./CanvasOutline.js";
import { type Screen, SECTION_PAD, type WorkspaceDoc } from "./canvasModel.js";
import { ViewScope } from "./stores/viewStore.js";

/** Sections on the canvas (the Canvas grouping docs page): drop to join, drag out to leave, hug, resize, wrap, the Section tool, the sidebar. */
const ROUTES = [
  { path: "/invoices", label: "Invoices", dynamic: false, source: "router" as const, file: "a.tsx", line: 1 },
  { path: "/invoices/new", label: "New invoice", dynamic: false, source: "router" as const, file: "b.tsx", line: 1 },
  { path: "/customers", label: "Customers", dynamic: false, source: "router" as const, file: "c.tsx", line: 1 },
];

function Harness({ initial, onSave }: { initial: WorkspaceDoc; onSave: (d: WorkspaceDoc) => void }) {
  const [doc, setDoc] = useState(initial);
  // Zoom 0.5 at the origin: a pointer move of 1px is 2 canvas px.
  return (
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas
        appUrl="http://localhost:5173/"
        doc={doc}
        onChange={(d) => {
          setDoc(d);
          onSave(d);
        }}
        routes={ROUTES}
        onOpen={() => undefined}
      />
    </ViewScope>
  );
}

afterEach(cleanup);
beforeEach(() => window.localStorage.removeItem(OUTLINE_PREFS_KEY));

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

const scr = (id: string, route: string, x: number, y = 0, over: Partial<Screen> = {}): Screen => ({ id, route, viewport: "desktop", x, y, w: 1280, h: 800, ...over });
const loose = (): WorkspaceDoc => ({
  schemaVersion: 2,
  screens: [scr("a", "/invoices", 0, 0, { states: ["empty", "loading"] }), scr("b", "/invoices/new", 1400), scr("c", "/customers", 4000)],
});
const section = (name: string) => screen.getAllByTestId("canvas-section").find((g) => g.dataset.name === name)!;
const box = (el: HTMLElement) => ["left", "top", "width", "height"].map((k) => parseFloat(el.style.getPropertyValue(k)));
const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.lastCall![0] as WorkspaceDoc;
const space = () => screen.getByTestId("canvas-space");
const title = (id: string) => screen.getAllByTestId("canvas-screen").find((s) => s.dataset.screen === id)!.querySelector<HTMLElement>("[data-testid=canvas-screen-title]")!;

describe("sections on the canvas", () => {
  it("there are no automatic groups: loose screens have no box, and the sidebar lists them flat", () => {
    render(<Harness initial={loose()} onSave={vi.fn()} />);
    expect(screen.queryByTestId("canvas-section")).toBeNull();
    expect(screen.queryByTestId("canvas-group")).toBeNull();
    const outline = screen.getByTestId("canvas-outline");
    expect(within(within(outline).getByTestId("outline-loose")).getAllByTestId("outline-screen").map((s) => s.dataset.screen)).toEqual(["a", "b", "c"]);
  });

  it("Ctrl+Alt+G wraps the selection in a hugging section; Undo takes it back", () => {
    const onSave = vi.fn();
    render(<Harness initial={loose()} onSave={onSave} />);
    fireEvent.pointerDown(title("a"), { button: 0 });
    fireEvent.pointerUp(space());
    fireEvent.pointerDown(title("b"), { button: 0, shiftKey: true });
    fireEvent.pointerUp(space());
    fireEvent.keyDown(space(), { key: "g", code: "KeyG", ctrlKey: true, altKey: true });
    const saved = last(onSave);
    expect(saved.sections).toEqual([expect.objectContaining({ screens: ["a", "b"], hug: true })]);
    expect(section("Section").textContent).toContain("2 screens · 2 states");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.queryByTestId("canvas-section")).toBeNull();
  });

  it("a screen dragged over a section lights it up and joins it on drop; the box grows in the same frame", () => {
    const onSave = vi.fn();
    const initial: WorkspaceDoc = { ...loose(), sections: [{ id: "s1", name: "Invoices", x: -100, y: -200, w: 3000, h: 1200, screens: ["a", "b"] }] };
    render(<Harness initial={initial} onSave={onSave} />);
    // c (x 4000) dragged 1300 canvas px left: its centre (3340) is outside the box (ends 2900)…
    fireEvent.pointerDown(title("c"), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(space(), { clientX: -650, clientY: 0 });
    expect(section("Invoices").dataset.drop).toBeUndefined();
    // …1700 px left: its centre (2940) is outside too; 1900 px: centre 2740, inside. The box is lit and already grown.
    fireEvent.pointerMove(space(), { clientX: -950, clientY: 0 });
    expect(section("Invoices").dataset.drop).toBe("true");
    expect(box(section("Invoices"))[2]).toBe(2100 + 1280 + SECTION_PAD + 100);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.pointerUp(space());
    expect(last(onSave).sections![0]!.screens).toEqual(["a", "b", "c"]);
    expect(section("Invoices").dataset.drop).toBeUndefined();
  });

  it("dragging the name tag moves the section with everything in it, notes included", () => {
    const onSave = vi.fn();
    const initial: WorkspaceDoc = {
      ...loose(),
      scratch: [{ id: "n1", kind: "note", x: 100, y: 100, w: 320, h: 220, text: "Totals first" }],
      sections: [{ id: "s1", name: "Invoices", x: -100, y: -200, w: 3000, h: 1200, screens: ["a", "b"], scratch: ["n1"] }],
    };
    render(<Harness initial={initial} onSave={onSave} />);
    fireEvent.pointerDown(within(section("Invoices")).getByTestId("canvas-section-label"), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(space(), { clientX: 60, clientY: 110 });
    // Live: the note moved with the box, in the same render.
    expect(screen.getByTestId("scratch-note").style.left).toBe("200px");
    expect(box(section("Invoices"))[0]).toBe(0);
    fireEvent.pointerUp(space());
    const saved = last(onSave);
    expect(saved.screens.map((s) => [s.id, s.x, s.y])).toEqual([
      ["a", 100, 200],
      ["b", 1500, 200],
      ["c", 4000, 0],
    ]);
    expect(saved.scratch![0]).toMatchObject({ x: 200, y: 300 });
  });

  it("a sticky note: added into Scratch, the box hugs it live while dragged inside, and it leaves when dragged out", () => {
    const onSave = vi.fn();
    render(<Harness initial={loose()} onSave={onSave} />);
    fireEvent.click(screen.getByTestId("scratch-add-note"));
    const scratch = section("Scratch");
    expect(scratch.dataset.kind).toBe("scratch");
    expect(scratch.textContent).toContain("1 note");
    const n = last(onSave).scratch![0]!;
    expect(box(scratch)).toEqual([n.x - SECTION_PAD, n.y - SECTION_PAD, n.w + SECTION_PAD * 2, n.h + SECTION_PAD * 2]);
    // A second note, so the section stays when the first leaves.
    fireEvent.click(screen.getByTestId("scratch-add-note"));
    expect(section("Scratch").textContent).toContain("2 notes");
    const [first] = screen.getAllByTestId("scratch-note");
    const before = box(section("Scratch"));
    // Dragged 100 canvas px up, still inside: the border follows the note in the same frame.
    fireEvent.pointerDown(first!, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(first!, { clientX: 0, clientY: -50 });
    expect(box(section("Scratch"))[1]).toBe(before[1]! - 100);
    expect(first!.style.top).toBe(`${n.y - 100}px`);
    // Dragged far down, out of the box: the border goes back to the other note before the drop…
    fireEvent.pointerMove(first!, { clientX: 0, clientY: 2000 });
    const second = last(onSave).scratch![1]!;
    expect(box(section("Scratch"))).toEqual([second.x - SECTION_PAD, second.y - SECTION_PAD, second.w + SECTION_PAD * 2, second.h + SECTION_PAD * 2]);
    // …and the drop takes it out of Scratch.
    fireEvent.pointerUp(first!);
    expect(last(onSave).sections!.find((s) => s.kind === "scratch")!.scratch).toEqual([second.id]);
    expect(section("Scratch").textContent).toContain("1 note");
  });

  it("the handles resize a section, never smaller than what it holds; it then keeps its size", () => {
    const onSave = vi.fn();
    const initial: WorkspaceDoc = {
      schemaVersion: 2,
      screens: [scr("a", "/invoices", 0), scr("b", "/invoices/new", 1400)],
      sections: [{ id: "s1", name: "Invoices", hug: true, x: -SECTION_PAD, y: -40 - SECTION_PAD, w: 1280 + SECTION_PAD * 2, h: 840 + SECTION_PAD * 2, screens: ["a"] }],
    };
    render(<Harness initial={initial} onSave={onSave} />);
    const east = within(section("Invoices")).getAllByTestId("section-handle").find((h) => h.dataset.handle === "e")!;
    // Dragged far left: clamped to a plus padding (live and on the drop).
    fireEvent.pointerDown(east, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(east, { clientX: -5000, clientY: 0 });
    expect(box(section("Invoices"))[2]).toBe(1280 + SECTION_PAD * 2);
    fireEvent.pointerUp(east);
    const s1 = last(onSave).sections![0]!;
    expect(s1.w).toBe(1280 + SECTION_PAD * 2);
    expect(s1.hug).toBeUndefined();
    // Dragged right over b: b joins.
    const east2 = within(section("Invoices")).getAllByTestId("section-handle").find((h) => h.dataset.handle === "e")!;
    fireEvent.pointerDown(east2, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(east2, { clientX: 1000, clientY: 0 });
    fireEvent.pointerUp(east2);
    expect(last(onSave).sections![0]!.screens).toEqual(["a", "b"]);
  });

  it("the Section tool (Shift+S) draws a section; what is inside joins it", () => {
    const onSave = vi.fn();
    render(<Harness initial={loose()} onSave={onSave} />);
    fireEvent.keyDown(space(), { key: "S", shiftKey: true });
    expect(screen.getByTestId("canvas-section-tool").getAttribute("aria-pressed")).toBe("true");
    fireEvent.pointerDown(space(), { button: 0, clientX: -50, clientY: -50 });
    fireEvent.pointerMove(space(), { clientX: 1500, clientY: 500 });
    expect(screen.getByTestId("section-draft")).toBeTruthy();
    fireEvent.pointerUp(space());
    const s = last(onSave).sections![0]!;
    // Drawn from (-100, -100); it grew up to keep a's title bar inside its padding.
    expect(s).toMatchObject({ x: -100, y: -40 - SECTION_PAD, w: 3100, h: 1100 + 20, screens: ["a", "b"] });
    expect(screen.getByTestId("canvas-section-tool").getAttribute("aria-pressed")).toBe("false");
    // It starts renaming, as a new section does.
    expect(screen.getByLabelText("Section name")).toBeTruthy();
  });

  it("the sidebar: sections are parents with their screens; a screen row dropped on a section moves it in", () => {
    const onSave = vi.fn();
    const initial: WorkspaceDoc = { ...loose(), sections: [{ id: "s1", name: "Invoices", hug: true, x: -100, y: -200, w: 3000, h: 1200, screens: ["a", "b"] }] };
    render(<Harness initial={initial} onSave={onSave} />);
    const outline = screen.getByTestId("canvas-outline");
    const sec = within(outline).getByTestId("outline-section");
    expect(within(sec).getAllByTestId("outline-screen").map((s) => s.dataset.screen)).toEqual(["a", "b"]);
    const row = within(outline).getAllByTestId("outline-screen").find((r) => r.dataset.screen === "c")!.querySelector<HTMLElement>(".ip-outline-row")!;
    const data = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? "", get types() { return [...data.keys()]; }, dropEffect: "", effectAllowed: "" };
    fireEvent.dragStart(row, { dataTransfer });
    fireEvent.dragOver(sec, { dataTransfer });
    expect(sec.dataset.drop).toBe("true");
    fireEvent.drop(sec, { dataTransfer });
    const saved = last(onSave);
    expect(saved.sections![0]!.screens).toEqual(["a", "b", "c"]);
    // Moved inside the section on the canvas too, beside what it holds.
    const c = saved.screens.find((s) => s.id === "c")!;
    expect(c.x).toBeGreaterThan(1400 + 1280);
    expect(c.y).toBe(0);
  });

  it("Group by kind makes the route areas sections in route order; Undo goes back", () => {
    const onSave = vi.fn();
    render(<Harness initial={{ ...loose(), scratch: [{ id: "n1", kind: "note", x: 0, y: 2000, w: 320, h: 220, text: "" }] }} onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "Group by kind" }));
    expect(last(onSave).sections!.map((s) => [s.name, s.kind, s.screens, s.scratch ?? []])).toEqual([
      ["Invoices", "pages", ["a", "b"], []],
      ["Customers", "pages", ["c"], []],
      ["Scratch", "scratch", [], ["n1"]],
    ]);
    expect(section("Scratch").textContent).toContain("Not in repo");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.queryByTestId("canvas-section")).toBeNull();
  });
});
