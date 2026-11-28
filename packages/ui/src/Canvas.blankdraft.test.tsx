/**
 * Blank drafts on the canvas home (#236), in jsdom: New blank draft, dropping library components into it, moving,
 * resizing and deleting them one Undo step at a time, and Make code calling the codegen port. The live renders and real
 * drags are covered by e2e/blank-draft.spec.ts.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addBlankDraft, blankDraftsOf } from "./blankDraftModel.js";
import { Canvas } from "./Canvas.js";
import { COMPONENT_DRAG_TYPE, type CanvasLibrary } from "./CanvasComponentNode.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import type { CatalogComponent } from "./components.js";
import { fakeDraftCodegen } from "./draftCodegen.js";
import { ViewScope } from "./stores/viewStore.js";

const comp = (name: string, props: CatalogComponent["props"] = []): CatalogComponent => ({
  name,
  file: `src/components/${name}.tsx`,
  line: 1,
  folder: "src/components",
  shared: true,
  props,
  extends: [],
  uses: 2,
});
const SIX = [
  comp("Button", [{ name: "variant", type: '"primary" | "secondary"', optional: true, values: ["primary", "secondary"], default: "primary" }]),
  comp("Card"),
  comp("StatusPill", [{ name: "status", type: '"Paid" | "Due"', optional: false, values: ["Paid", "Due"] }]),
  comp("StateMessage", [{ name: "title", type: "string", optional: false }]),
  comp("DownloadIcon"),
  comp("HelpIcon"),
];
const library: CanvasLibrary = { list: SIX, harness: true, loadDetail: async () => ({ ...SIX[0]!, callSites: [] }), onOpen: vi.fn() };

/** One empty draft at the canvas origin (its top-left at 0, 0). */
const withDraft = (): WorkspaceDoc => ({ schemaVersion: 2, screens: [], blankDrafts: addBlankDraft([], { x: 640, y: 400 }).drafts });

function Harness({ initial, onSave, codegen }: { initial: WorkspaceDoc; onSave: (d: WorkspaceDoc) => void; codegen?: ReturnType<typeof fakeDraftCodegen> }) {
  const [doc, setDoc] = useState(initial);
  // Zoom 0.5 at the origin: 1 screen px is 2 canvas px.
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
        library={library}
        {...(codegen ? { draftCodegen: codegen } : {})}
      />
    </ViewScope>
  );
}

afterEach(cleanup);

class TestPointerEvent extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
  }
}
// …nor DragEvent, so a drop would have no clientX.
class TestDragEvent extends MouseEvent {}
const hadPointerEvent = "PointerEvent" in window;
const hadDragEvent = "DragEvent" in window;
beforeAll(() => {
  if (!hadPointerEvent) (window as unknown as { PointerEvent: unknown }).PointerEvent = TestPointerEvent;
  if (!hadDragEvent) (window as unknown as { DragEvent: unknown }).DragEvent = TestDragEvent;
});
afterAll(() => {
  if (!hadPointerEvent) delete (window as unknown as { PointerEvent?: unknown }).PointerEvent;
  if (!hadDragEvent) delete (window as unknown as { DragEvent?: unknown }).DragEvent;
});

const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)![0] as WorkspaceDoc;
const items = (fn: ReturnType<typeof vi.fn>) => blankDraftsOf(last(fn))[0]!.items;
const body = () => screen.getByTestId("blank-draft-body");
const dragData = (c: CatalogComponent) => ({
  types: [COMPONENT_DRAG_TYPE, "text/plain"],
  getData: (t: string) => (t === COMPONENT_DRAG_TYPE ? JSON.stringify({ name: c.name, file: c.file }) : ""),
  dropEffect: "none",
});
/** Drop `c` at this screen point (jsdom boxes are 0 × 0 at the origin: canvas point = screen point / 0.5). */
const drop = (c: CatalogComponent, clientX: number, clientY: number) => {
  fireEvent.dragOver(body(), { dataTransfer: dragData(c), clientX, clientY });
  fireEvent.drop(body(), { dataTransfer: dragData(c), clientX, clientY });
};
const undo = () => fireEvent.click(screen.getByRole("button", { name: "Undo" }));

describe("blank drafts on the canvas (#236)", () => {
  it("New blank draft (Insert) puts an empty, named draft frame on the canvas", () => {
    const onSave = vi.fn();
    render(<Harness initial={{ schemaVersion: 2, screens: [] }} onSave={onSave} />);
    fireEvent.click(screen.getByTestId("canvas-add-blank-draft"));
    expect(screen.getByTestId("blank-draft").dataset.draft).toBe("blank-draft");
    expect((screen.getByRole("textbox", { name: "Draft name" }) as HTMLInputElement).value).toBe("blank-draft");
    expect(screen.getByTestId("blank-draft-meta").textContent).toBe("Blank draft · 0 components");
    expect(blankDraftsOf(last(onSave))).toHaveLength(1);
  });

  it("dropping 6 library components gives 6 items at their drop points with their default props; Undo takes one back", () => {
    const onSave = vi.fn();
    render(<Harness initial={withDraft()} onSave={onSave} />);
    const points = [
      [100, 50],
      [300, 50],
      [500, 50],
      [100, 200],
      [300, 200],
      [500, 200],
    ] as const;
    SIX.forEach((c, k) => drop(c, points[k]![0], points[k]![1]));
    expect(screen.getAllByTestId("blank-draft-item")).toHaveLength(6);
    const placed = items(onSave);
    expect(placed.map((i) => i.component)).toEqual(SIX.map((c) => c.name));
    placed.forEach((i, k) => expect({ x: i.x + i.w / 2, y: i.y + i.h / 2 }).toEqual({ x: points[k]![0] * 2, y: points[k]![1] * 2 }));
    expect(placed[0]!.props).toEqual({ variant: "primary" });
    expect(placed[2]!.props).toEqual({ status: "Paid" });
    expect(placed[3]!.props).toEqual({ title: "Title" });
    // Each is the real component through the Library's harness page.
    const src = within(screen.getAllByTestId("blank-draft-item")[0]!).getByTestId("blank-draft-render").getAttribute("src")!;
    expect(new URL(src).searchParams.get("name")).toBe("Button");
    expect(new URL(src).searchParams.get("single")).toBe("1");
    expect(screen.getByTestId("blank-draft-meta").textContent).toContain("6 components");
    undo();
    expect(screen.getAllByTestId("blank-draft-item")).toHaveLength(5);
  });

  it("move, resize and delete are each one step; Undo restores each", () => {
    const onSave = vi.fn();
    render(<Harness initial={withDraft()} onSave={onSave} />);
    drop(SIX[0]!, 200, 100);
    const start = items(onSave)[0]!;
    const item = () => screen.getByTestId("blank-draft-item");

    fireEvent.pointerDown(item(), { button: 0, clientX: 200, clientY: 100 });
    fireEvent.pointerMove(item(), { clientX: 230, clientY: 120 });
    fireEvent.pointerUp(item(), { clientX: 230, clientY: 120 });
    expect(items(onSave)[0]).toMatchObject({ x: start.x + 60, y: start.y + 40 });

    const corner = screen.getByTestId("blank-draft-resize");
    fireEvent.pointerDown(corner, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(corner, { clientX: 50, clientY: 10 });
    fireEvent.pointerUp(corner, { clientX: 50, clientY: 10 });
    expect(items(onSave)[0]).toMatchObject({ w: start.w + 100, h: start.h + 20 });

    fireEvent.keyDown(item(), { key: "Delete" });
    expect(screen.queryByTestId("blank-draft-item")).toBeNull();

    undo();
    expect(items(onSave)[0]).toMatchObject({ x: start.x + 60, y: start.y + 40, w: start.w + 100, h: start.h + 20 });
    undo();
    expect(items(onSave)[0]).toMatchObject({ x: start.x + 60, y: start.y + 40, w: start.w, h: start.h });
    undo();
    expect(items(onSave)[0]).toMatchObject({ x: start.x, y: start.y });
  });

  it("Make code sends the layout to the codegen port and says what came back", async () => {
    const codegen = fakeDraftCodegen();
    render(<Harness initial={withDraft()} onSave={vi.fn()} codegen={codegen} />);
    expect((screen.getByTestId("blank-draft-make-code") as HTMLButtonElement).disabled).toBe(true);
    SIX.forEach((c, k) => drop(c, 100 + 80 * k, 100));
    await act(async () => {
      fireEvent.click(screen.getByTestId("blank-draft-make-code"));
    });
    expect(codegen.calls).toHaveLength(1);
    expect(codegen.calls[0]!.draft).toBe("blank-draft");
    expect(codegen.calls[0]!.items.map((i) => i.component)).toEqual(SIX.map((c) => c.name));
    await waitFor(() => expect(screen.getByTestId("blank-draft-status").textContent).toContain("Laid out 6 components for inspa/drafts/blank-draft/BlankDraft.tsx. Not written yet"));
  });

  it("a drop on the draft doesn't also make a component node on the canvas", () => {
    const onSave = vi.fn();
    render(<Harness initial={withDraft()} onSave={onSave} />);
    drop(SIX[1]!, 100, 100);
    expect(last(onSave).components).toBeUndefined();
    expect(items(onSave)).toHaveLength(1);
  });
});
