/**
 * Pinned states on the canvas home (#234), in jsdom with the fake overlay (./MockStateOverlay.ts) answering the
 * capture / restore messages: "Pin this state" asks the screen's frame, names the state and puts a frame in the
 * screen's state row; the pin is saved, survives a reload (and the frame asks for its restore), and a failed
 * restore says so instead of showing the base route. The live app is e2e/canvas-pinned-states.spec.ts.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import { parseDoc, type Screen, type WorkspaceDoc } from "./canvasModel.js";
import { MockStateOverlay } from "./MockStateOverlay.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { RESTORE_STATE } from "./stateRecipe.js";
import { ViewScope } from "./stores/viewStore.js";

const DOC: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, label: "Invoices" },
    { id: "s2", route: "/settings", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
  ],
};

function Harness({ initial = DOC, onOpen = () => undefined, onSave = () => undefined }: { initial?: WorkspaceDoc; onOpen?: (s: Screen, at?: { route?: string }) => void; onSave?: (d: WorkspaceDoc) => void }) {
  const [doc, setDoc] = useState(initial);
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
        onOpen={onOpen}
      />
    </ViewScope>
  );
}

afterEach(cleanup);

// jsdom has no PointerEvent, so Testing Library would fire plain Events without a button.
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

const screenEl = (id: string) => document.querySelector(`[data-testid="canvas-screen"][data-screen="${id}"]`) as HTMLElement;
const pinnedEls = () => screen.queryAllByTestId("canvas-pinned");
const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)![0] as WorkspaceDoc;
const screenFrame = (id: string) => {
  const f = screenEl(id).querySelector("iframe");
  expect(f, `screen ${id} runs a live frame`).not.toBeNull();
  return f as HTMLIFrameElement;
};
/** The app in a frame says it is ready (its overlay loaded). */
const ready = (f: HTMLIFrameElement) => act(() => void window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready", version: PROTOCOL_VERSION }, source: f.contentWindow })));

async function pinFromMenu(name?: string) {
  fireEvent.click(within(screenEl("s1")).getByTestId("canvas-pin-state"));
  const field = (await screen.findByTestId("pin-state-name")) as HTMLInputElement;
  if (name !== undefined) fireEvent.change(field, { target: { value: name } });
  fireEvent.click(screen.getByTestId("pin-state-submit"));
  await waitFor(() => expect(screen.queryByTestId("pin-state")).toBeNull());
}

describe("Pin this state (#234)", () => {
  it("asks the frame for the state, offers the dialog's title as the name, and pins a frame in the screen's state row", async () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    const app = new MockStateOverlay(screenFrame("s1").contentWindow!, { capture: { recipe: { clicks: ["New invoice"] }, title: "New invoice modal" } });
    fireEvent.click(within(screenEl("s1")).getByTestId("canvas-pin-state"));
    const field = (await screen.findByTestId("pin-state-name")) as HTMLInputElement;
    expect(app.asked.map((a) => a.type)).toEqual(["inspa:capture-state"]);
    expect(field.value).toBe("Invoices · New invoice modal");
    fireEvent.click(screen.getByTestId("pin-state-submit"));
    await waitFor(() => expect(pinnedEls()).toHaveLength(1));
    const frame = pinnedEls()[0]!;
    expect(within(frame).getByTestId("canvas-pinned-label").textContent).toBe("Invoices · New invoice modal");
    expect(frame.getAttribute("data-of")).toBe("s1");
    // In the state row: right of the screen, half its size, top-aligned.
    expect([frame.style.left, frame.style.width]).toEqual(["1340px", "640px"]);
    const saved = last(onSave);
    expect(saved.screens[0]!.pinned).toEqual([{ id: "p1", name: "Invoices · New invoice modal", route: "/invoices", recipe: { clicks: ["New invoice"] } }]);
    // The screen the row now covers moved out of the way.
    expect(saved.screens[1]!.x).toBeGreaterThanOrEqual(1340 + 640 + 120);
  });

  it("after a data-state frame in the row; Undo takes the pin back", async () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} initial={{ ...DOC, screens: [{ ...DOC.screens[0]!, states: ["loading"] }, { ...DOC.screens[1]!, x: 4000 }] }} />);
    new MockStateOverlay(screenFrame("s1").contentWindow!);
    await pinFromMenu("Invoices · New invoice");
    expect(pinnedEls()[0]!.style.left).toBe(`${1280 + 60 + 640 + 60}px`);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(pinnedEls()).toHaveLength(0);
    expect(last(onSave).screens[0]!.pinned).toBeUndefined();
  });

  it("is in the command palette for the selected screen", async () => {
    render(<Harness />);
    const app = new MockStateOverlay(screenFrame("s1").contentWindow!);
    fireEvent.pointerDown(within(screenEl("s1")).getByTestId("canvas-screen-title"), { button: 0 });
    fireEvent.pointerUp(screen.getByTestId("canvas-space"));
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.click(await screen.findByText("Pin this state"));
    await screen.findByTestId("pin-state-name");
    expect(app.asked).toHaveLength(1);
  });

  it("says why when the app can't capture the state, and pins nothing", async () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    new MockStateOverlay(screenFrame("s1").contentWindow!, { capture: { fail: "Nothing is open on this page." } });
    fireEvent.click(within(screenEl("s1")).getByTestId("canvas-pin-state"));
    expect((await screen.findByTestId("pin-state-error")).textContent).toBe("Nothing is open on this page.");
    expect(screen.queryByTestId("pin-state-submit")).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("renames and removes a pinned state from its menu", async () => {
    const onSave = vi.fn();
    const onOpen = vi.fn();
    render(<Harness onSave={onSave} onOpen={onOpen} />);
    new MockStateOverlay(screenFrame("s1").contentWindow!);
    await pinFromMenu("Draft");
    fireEvent.click(within(pinnedEls()[0]!).getByTestId("canvas-pinned-rename"));
    const field = (await screen.findByTestId("pin-state-name")) as HTMLInputElement;
    expect(field.value).toBe("Draft");
    fireEvent.change(field, { target: { value: "Invoices · Wizard step 3" } });
    fireEvent.click(screen.getByTestId("pin-state-submit"));
    await waitFor(() => expect(within(pinnedEls()[0]!).getByTestId("canvas-pinned-label").textContent).toBe("Invoices · Wizard step 3"));
    fireEvent.click(within(pinnedEls()[0]!).getByTestId("canvas-pinned-open"));
    expect(onOpen.mock.calls[0]![1]).toEqual({ route: "/invoices" });
    fireEvent.click(within(pinnedEls()[0]!).getByTestId("canvas-pinned-remove-item"));
    expect(pinnedEls()).toHaveLength(0);
    expect(last(onSave).screens[0]!.pinned).toBeUndefined();
  });
});

describe("a pinned frame restores its state (#234)", () => {
  const PINNED: WorkspaceDoc = {
    ...DOC,
    screens: [{ ...DOC.screens[0]!, pinned: [{ id: "p1", name: "Invoices · New invoice modal", route: "/invoices", recipe: { clicks: ["New invoice"] } }] }, { ...DOC.screens[1]!, x: 3000 }],
  };
  /** Start the pinned frame's live app (its screen loaded), and fake the overlay in it. */
  const startPinned = (options?: ConstructorParameters<typeof MockStateOverlay>[1]) => {
    fireEvent.load(screenFrame("s1"));
    const f = within(pinnedEls()[0]!).getByTestId("canvas-pinned-live") as HTMLIFrameElement;
    expect(f.src).toBe("http://localhost:5173/invoices");
    return { f, app: new MockStateOverlay(f.contentWindow!, options) };
  };

  it("after a reload the pin is still there: the frame loads its route and asks the app to restore the recipe", async () => {
    // What was saved, read back as the canvas reads it.
    render(<Harness initial={parseDoc(JSON.parse(JSON.stringify(PINNED)))} />);
    expect(pinnedEls()).toHaveLength(1);
    const { f, app } = startPinned();
    // Until the app says it is restored, the frame is hidden (the cached shot or the name shows).
    expect(pinnedEls()[0]!.getAttribute("data-restore")).toBe("pending");
    expect(f.hasAttribute("data-loading")).toBe(true);
    ready(f);
    expect(app.restores).toEqual([{ type: RESTORE_STATE, id: expect.any(String), recipe: { clicks: ["New invoice"] } }]);
    await waitFor(() => expect(pinnedEls()[0]!.getAttribute("data-restore")).toBe("restored"));
    expect(f.hasAttribute("data-loading")).toBe(false);
  });

  it("a failed restore shows the error label with Remove, not the base route", async () => {
    const onSave = vi.fn();
    render(<Harness initial={PINNED} onSave={onSave} />);
    const { f } = startPinned({ restore: { fail: '"New invoice" isn\'t on this page any more.' } });
    ready(f);
    await waitFor(() => expect(pinnedEls()[0]!.getAttribute("data-restore")).toBe("failed"));
    const frame = pinnedEls()[0]!;
    expect(within(frame).getByTestId("canvas-pinned-failed").textContent).toContain("Couldn't open this state");
    // The app on the base route is never shown as if it were the state.
    expect(within(frame).queryByTestId("canvas-pinned-live")).toBeNull();
    fireEvent.click(within(frame).getByTestId("canvas-pinned-failed-remove"));
    expect(pinnedEls()).toHaveLength(0);
    expect(last(onSave).screens[0]!.pinned).toBeUndefined();
  });

  it("an app that never answers the restore fails too", async () => {
    vi.useFakeTimers();
    try {
      render(<Harness initial={PINNED} />);
      const { f } = startPinned({ restore: "silent" });
      ready(f);
      expect(pinnedEls()[0]!.getAttribute("data-restore")).toBe("pending");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(pinnedEls()[0]!.getAttribute("data-restore")).toBe("failed");
    } finally {
      vi.useRealTimers();
    }
  });
});
