// The selection chip in the new editor (#487, master doc › E06 Overlay, OV-3; E14 SY-2), mounted in a real Editor under
// jsdom: its label crossfades when the words change (the kit's .k-label-out markup), never from nothing and at once
// under reduced motion; a click on it opens the rail's Layers panel; and the selection is announced with "N like this".
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  createDocStore,
  createFramesStore,
  createSessionStore,
  createViewStore,
  DEFAULT_VIEWPORTS,
  Editor,
  NO_SNAPSHOTS,
  type FramesProp,
  type Frame,
} from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const VW = 1440;
const VH = 900;
const ORIGIN = "http://localhost:5173";

const FRAME: Frame = { id: "inv", name: "Invoices", route: "/invoices", x: 100, y: 50, w: 640, h: 400, src: `${ORIGIN}/invoices` };

// Two rows, each with a StatusPill written at the same place, and a cell.
const BOXES = [
  { src: "Table.tsx:5:3", tag: "table", component: "InvoiceTable", x: 0, y: 0, width: 400, height: 200 },
  { src: "Row.tsx:6:5", tag: "td", x: 10, y: 10, width: 100, height: 20 },
  { src: "StatusPill.tsx:3:10", tag: "span", component: "StatusPill", x: 300, y: 40, width: 60, height: 20 },
  { src: "StatusPill.tsx:3:10", tag: "span", component: "StatusPill", x: 300, y: 140, width: 60, height: 20 },
];

beforeEach(() => {
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(VW);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(VH);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const nextFrame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

function mount(reducedMotion: boolean, frames?: FramesProp) {
  const view = createViewStore({ reducedMotion, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: [FRAME], loaded: true });
  render(<Editor session={createSessionStore()} doc={doc} view={view} snapshots={NO_SNAPSHOTS} {...(frames ? { frames } : {})} />);
  const iframe = document.querySelector<HTMLIFrameElement>(`[data-frame="inv"] iframe`)!;
  return { view, win: iframe.contentWindow! };
}

async function answerBoxes(win: Window) {
  const posted = vi.spyOn(win, "postMessage").mockImplementation(() => undefined);
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready", version: 1, url: FRAME.src }, origin: ORIGIN, source: win }));
  });
  const ask = posted.mock.calls.map((c) => c[0] as { type: string; requestId: string }).find((m) => m.type === "inspa:get-boxes")!;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "inspa:boxes", version: 1, requestId: ask.requestId, scrollX: 0, scrollY: 0, width: 640, height: 400, boxes: BOXES },
        origin: ORIGIN,
        source: win,
      }),
    );
  });
}

function press(fx: number, fy: number, init: MouseEventInit = {}) {
  const body = document.querySelector('[data-frame="inv"] .ed-frame')!;
  act(() => void body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: FRAME.x + fx, clientY: FRAME.y + fy, ...init })));
  act(() => void body.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: FRAME.x + fx, clientY: FRAME.y + fy, ...init })));
}

const chip = () => screen.getByTestId("editor-selbar-tag");
const labels = () => [...chip().querySelectorAll(".k-label")].map((n) => [n.className, n.textContent]);

describe("selection chip (OV-3)", () => {
  it("appears with one label, then crossfades to new words, the old ones out of flow until their animationend", async () => {
    const { win } = mount(false);
    await answerBoxes(win);
    press(310, 48);
    await nextFrame();
    expect(labels()).toEqual([["k-label", "◇ StatusPill"]]);

    press(310, 148, { shiftKey: true });
    await nextFrame();
    expect(labels()).toEqual([
      ["k-label k-label-out", "◇ StatusPill"],
      ["k-label", "2 layers"],
    ]);
    fireEvent.animationEnd(screen.getByTestId("editor-selbar-tag-out"));
    expect(labels()).toEqual([["k-label", "2 layers"]]);
  });

  it("swaps the words at once under reduced motion", async () => {
    const { win } = mount(true);
    await answerBoxes(win);
    press(310, 48);
    press(20, 15);
    await nextFrame();
    expect(labels()).toEqual([["k-label", "◇ InvoiceTable"]]);
  });

  it("drops the old words after a short fallback when animationend never comes", async () => {
    const { win } = mount(false);
    await answerBoxes(win);
    press(310, 48);
    press(20, 15);
    expect(labels()).toHaveLength(2);
    await act(() => new Promise((r) => setTimeout(r, 260)));
    expect(labels()).toEqual([["k-label", "◇ InvoiceTable"]]);
  });

  it("a click on the chip opens Layers", async () => {
    const { win } = mount(true);
    await answerBoxes(win);
    press(310, 48);
    await nextFrame();
    expect(chip().tagName).toBe("BUTTON");
    expect(chip().getAttribute("title")).toBe("Show in Layers");
    expect(screen.queryByTestId("editor-panel")).toBeNull();
    act(() => void fireEvent.click(chip()));
    expect(screen.getByTestId("editor-panel").dataset.panel).toBe("layers");
    // The element stays selected.
    expect(labels()).toEqual([["k-label", "◇ StatusPill"]]);
  });

  it("in Simple the chip is a plain label (Simple has no Layers)", async () => {
    const { win, view } = mount(true);
    act(() => view.getState().setDepth("draft"));
    await answerBoxes(win);
    press(310, 48);
    await nextFrame();
    expect(chip().tagName).toBe("DIV");
  });
});

describe("selection announcement (SY-2)", () => {
  it("says how many are like this when others are written at the same place", async () => {
    const { win } = mount(true);
    await answerBoxes(win);
    const live = screen.getByTestId("editor-overlay-live");
    press(310, 48);
    // No facts from the host: the size is the frame's width on the canvas, as its size chip reads it; no dark mode, no theme.
    expect(live.textContent).toBe("StatusPill, component, on Invoices, Tablet. 2 like this.");
    press(20, 15);
    expect(live.textContent).toBe("InvoiceTable, component, on Invoices, Tablet");
  });

  it("says the frame's size and theme as its header chips do, and follows a change to them", async () => {
    const store = createFramesStore({
      frames: { inv: { states: [], current: null, viewport: 1280, theme: "light", status: { kind: "live" }, kind: "route" } },
      viewports: {
        ...DEFAULT_VIEWPORTS,
        breakpoints: [{ name: "md", width: 768, source: "tailwind-config", file: "tailwind.config.js" }],
        darkMode: { has: true, mechanism: "class", selector: ".dark" },
      },
    });
    const { win } = mount(true, { store });
    await answerBoxes(win);
    const live = screen.getByTestId("editor-overlay-live");
    press(310, 48);
    expect(live.textContent).toBe("StatusPill, component, on Invoices, Desktop, light. 2 like this.");
    act(() => store.getState().mirror({ frames: { inv: { ...store.getState().frames.inv!, theme: "dark" } } }));
    press(20, 15);
    expect(live.textContent).toBe("InvoiceTable, component, on Invoices, Desktop, dark");
  });
});
