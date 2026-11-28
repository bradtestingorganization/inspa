/** Draw on the page (#734): the Draw tool, marks, undo / redo, and what a prompt with a drawing sends. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { EditRequest, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type MarkBox } from "./protocol.js";

afterEach(cleanup);

// jsdom has no PointerEvent: a MouseEvent carries clientX / button, which is all the layer reads.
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

const APP = "http://localhost:5173";
const CUSTOMER: MarkBox = { src: "src/billing/InvoiceTable.tsx:15:11", tag: "th", component: "InvoiceTable", x: 40, y: 120, width: 200, height: 40 };
const PAGE: MarkBox = { src: "src/billing/InvoicesPage.tsx:10:5", tag: "main", component: "InvoicesPage", x: 0, y: 0, width: 1280, height: 800 };

function post(data: object, source?: Window | null) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data }, ...(source ? { source } : {}) }));
  });
}

async function setup(over: Partial<InspaApi> = {}) {
  const edit = vi.fn(async (_req: EditRequest) => ({ ok: true, message: "Done", files: ["src/billing/InvoiceTable.tsx"] }));
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit,
    ...over,
  } satisfies InspaApi;
  render(<App api={api} search="?view=editor" />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  await act(async () => {});
  const win = frame.contentWindow!;
  // The overlay: answers `inspa:get-boxes` with the page's boxes.
  const spy = vi.spyOn(win, "postMessage").mockImplementation((msg: unknown) => {
    const m = msg as { type?: string; requestId?: string };
    if (m.type === "inspa:get-boxes") {
      setTimeout(() => post({ type: "inspa:boxes", requestId: m.requestId, scrollX: 0, scrollY: 0, width: 1280, height: 800, boxes: [PAGE, CUSTOMER] }, win), 0);
    }
  });
  post({ type: "inspa:ready", url: `${APP}/` });
  await act(async () => {});
  return { api, edit, spy };
}

const layer = () => screen.getByTestId("draw-layer");
function drag(from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(layer(), { button: 0, clientX: from[0], clientY: from[1], pointerId: 1 });
  fireEvent.pointerMove(layer(), { clientX: (from[0] + to[0]) / 2, clientY: (from[1] + to[1]) / 2, pointerId: 1 });
  fireEvent.pointerUp(layer(), { clientX: to[0], clientY: to[1], pointerId: 1 });
}
const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(window, { key: k, ...mods });

describe("Draw on the page (#734)", () => {
  it("D turns the tool on with its toolbar; Esc turns it off", async () => {
    await setup();
    expect(screen.queryByTestId("draw-layer")).toBeNull();
    key("p");
    expect(await screen.findByTestId("draw-bar")).toBeTruthy();
    expect(screen.getByTestId("draw-tool").getAttribute("aria-pressed")).toBe("true");
    for (const t of ["Pen", "Box", "Arrow", "Note"]) expect(screen.getByRole("button", { name: t })).toBeTruthy();
    key("Escape");
    await waitFor(() => expect(screen.queryByTestId("draw-bar")).toBeNull());
    expect(screen.getByTestId("draw-tool").getAttribute("aria-pressed")).toBe("false");
  });

  it("draws boxes and notes; ⌘Z / ⇧⌘Z undo and redo marks while drawing", async () => {
    await setup();
    fireEvent.click(screen.getByTestId("draw-tool"));
    fireEvent.click(screen.getByRole("button", { name: "Box" }));
    drag([30, 110], [250, 170]);
    expect(layer().getAttribute("data-marks")).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Note" }));
    fireEvent.pointerDown(layer(), { button: 0, clientX: 300, clientY: 300, pointerId: 1 });
    const note = await screen.findByLabelText("Note text");
    fireEvent.change(note, { target: { value: "more room" } });
    fireEvent.keyDown(note, { key: "Enter" });
    expect(layer().getAttribute("data-marks")).toBe("2");
    expect(screen.getByTestId("draw-note").textContent).toContain("more room");
    key("z", { ctrlKey: true });
    expect(layer().getAttribute("data-marks")).toBe("1");
    key("z", { ctrlKey: true, shiftKey: true });
    expect(layer().getAttribute("data-marks")).toBe("2");
    // The chip names the marked element once the overlay's boxes are in.
    expect((await screen.findByTestId("draw-chip")).textContent).toContain("2 marks on <InvoiceTable>");
  });

  it("sends the marks with their elements, with no selection needed; the marks clear after send", async () => {
    const { edit } = await setup();
    key("p");
    fireEvent.click(screen.getByRole("button", { name: "Box" }));
    drag([30, 110], [250, 170]);
    await screen.findByText(/1 mark on <InvoiceTable>/);
    key("Escape");
    const input = screen.getByLabelText("Describe the change") as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    fireEvent.change(input, { target: { value: "make this bolder" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
    const req = edit.mock.calls[0]![0];
    expect(req.selection.src).toBe(CUSTOMER.src);
    expect(req.marks).toEqual([{ n: 1, kind: "box", src: CUSTOMER.src, tag: "th", component: "InvoiceTable", rect: { x: 30, y: 110, width: 220, height: 60 } }]);
    // No exportImage on this server: the marks still go, and the designer is told why there's no screenshot.
    expect(req.images).toBeUndefined();
    await waitFor(() => expect(screen.queryByTestId("draw-layer")).toBeNull());
    expect(screen.queryByTestId("draw-chip")).toBeNull();
    expect(screen.getByTestId("image-note").textContent).toMatch(/no screenshot/i);
  });

  it("the Design tab has a Sketch section while there are marks: Build sends them, Delete clears them (Ink v8, H4)", async () => {
    const { edit } = await setup();
    key("p");
    fireEvent.click(screen.getByRole("button", { name: "Box" }));
    drag([30, 110], [250, 170]);
    await screen.findByText(/1 mark on <InvoiceTable>/);
    const section = await screen.findByTestId("sketch-section");
    expect(section.textContent).toContain("One mark on the page");
    fireEvent.click(within(section).getByRole("button", { name: "Delete" }));
    expect(screen.queryByTestId("sketch-section")).toBeNull();
    drag([30, 110], [250, 170]);
    const again = await screen.findByTestId("sketch-section");
    fireEvent.click(within(again).getByRole("button", { name: "Build" }));
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
    expect(edit.mock.calls[0]![0].prompt).toBe("Build this from the sketch");
    expect(edit.mock.calls[0]![0].marks).toHaveLength(1);
  });
});
