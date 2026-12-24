// The new editor's overlay layer (#487, master doc › E06 Overlay, OV-1) mounted in a real Canvas under jsdom: the bridge
// asks a live frame for its boxes, the hover outline follows the pointer from the cached tree (⌘ reaching the deepest
// element, also when ⌘ is pressed or released with the pointer still), and a press selects. jsdom has no layout and no
// CSS.escape, and every unhandled error or rejection fails the test (QA of #498: they used to escape the run).
import { act, cleanup, render, screen } from "@testing-library/react";
import { createDocStore, createSessionStore, createViewStore, Editor, NO_SNAPSHOTS, type Frame } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const VW = 1440;
const VH = 900;
const ORIGIN = "http://localhost:5173";

const FRAME: Frame = { id: "inv", name: "Invoices", route: "/invoices", x: 100, y: 50, w: 640, h: 400, src: `${ORIGIN}/invoices` };

// A row with a StatusPill instance and the text inside it.
const BOXES = [
  { src: "Table.tsx:5:3", tag: "tr", component: "InvoiceTable", x: 0, y: 0, width: 400, height: 100 },
  { src: "StatusPill.tsx:3:10", tag: "span", component: "StatusPill", x: 300, y: 40, width: 60, height: 20 },
  { src: "StatusPill.tsx:4:12", tag: "b", component: "StatusPill", x: 305, y: 44, width: 30, height: 12 },
];

let errors: unknown[] = [];
const onRejection = (reason: unknown) => errors.push(reason);
const onError = (e: ErrorEvent) => errors.push(e.error ?? e.message);

beforeEach(() => {
  errors = [];
  process.on("unhandledRejection", onRejection);
  window.addEventListener("error", onError);
  // jsdom has no CSS.escape; make sure the overlay never needs it, whatever the environment.
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(VW);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(VH);
});

afterEach(async () => {
  // Give any stray promise a turn to reject before the check.
  await new Promise((r) => setTimeout(r, 0));
  process.off("unhandledRejection", onRejection);
  window.removeEventListener("error", onError);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(errors).toEqual([]);
});

const nextFrame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

function mount() {
  const view = createViewStore({ tool: "edit", reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: [FRAME], loaded: true });
  render(<Editor session={createSessionStore()} doc={doc} view={view} snapshots={NO_SNAPSHOTS} />);
  const iframe = document.querySelector<HTMLIFrameElement>(`[data-frame="inv"] iframe`)!;
  return { view, iframe, win: iframe.contentWindow! };
}

/** The frame says it is ready; the editor asks for its boxes, and the frame answers. */
async function answerBoxes(win: Window) {
  const posted = vi.spyOn(win, "postMessage").mockImplementation(() => undefined);
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready", version: 1, url: FRAME.src }, origin: ORIGIN, source: win }));
  });
  const ask = posted.mock.calls.map((c) => c[0] as { type: string; requestId: string }).find((m) => m.type === "inspa:get-boxes");
  expect(ask).toBeTruthy();
  expect(posted.mock.calls[0]![1]).toBe(ORIGIN);
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "inspa:boxes", version: 1, requestId: ask!.requestId, scrollX: 0, scrollY: 0, width: 640, height: 400, boxes: BOXES },
        origin: ORIGIN,
        source: win,
      }),
    );
  });
}

/** A pointer event at a point inside the frame, in frame coordinates (camera at 0,0 and 100%). */
function pointer(type: string, fx: number, fy: number, init: MouseEventInit = {}) {
  const body = document.querySelector('[data-frame="inv"] .ed-frame')!;
  body.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: FRAME.x + fx, clientY: FRAME.y + fy, ...init }));
}

const hover = () => screen.getByTestId("editor-hover");

describe("overlay layer (OV-1)", () => {
  it("mounts in the canvas with a live frame and raises no unhandled error, before any answer", async () => {
    mount();
    await nextFrame();
    expect(screen.getByTestId("editor-overlay")).toBeTruthy();
    expect(hover().hidden).toBe(true);
  });

  it("outlines the instance under the pointer from the frame's boxes; ⌘ reaches the deepest, with or without a move", async () => {
    const { win } = mount();
    await answerBoxes(win);
    expect(screen.getByTestId("editor-overlay").dataset.boxes).toBe("3");

    act(() => pointer("pointermove", 310, 48));
    await nextFrame();
    expect(hover().hidden).toBe(false);
    expect(hover().dataset.name).toBe("StatusPill");
    expect(hover().style.transform).toBe(`translate(${FRAME.x + 300}px, ${FRAME.y + 40}px)`);
    expect(hover().style.width).toBe("60px");

    // ⌘ pressed with the pointer still: the outline goes to the deepest element, and back out on release.
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Meta", metaKey: true })));
    await nextFrame();
    expect(hover().style.transform).toBe(`translate(${FRAME.x + 305}px, ${FRAME.y + 44}px)`);
    act(() => void window.dispatchEvent(new KeyboardEvent("keyup", { key: "Meta", metaKey: false })));
    await nextFrame();
    expect(hover().style.transform).toBe(`translate(${FRAME.x + 300}px, ${FRAME.y + 40}px)`);

    act(() => pointer("pointermove", 310, 48, { ctrlKey: true }));
    await nextFrame();
    expect(hover().style.width).toBe("30px");
  });

  it("a press on an element selects it and its chip names it; the frame is selected too", async () => {
    const { win, view } = mount();
    await answerBoxes(win);
    act(() => pointer("pointerdown", 310, 48));
    // MO-SEL-10: the press could still grow into a marquee, so its select waits for a release with no drag.
    act(() => pointer("pointerup", 310, 48));
    await nextFrame();
    expect(screen.getByTestId("editor-selbar-tag").textContent).toBe("StatusPill");
    expect(view.getState().selected).toBe("inv");
  });

  it("asks nothing of a frame whose window cannot be found, and still raises nothing", async () => {
    const { iframe } = mount();
    // The frame's window goes away under the bridge: its load and its messages find none.
    await act(async () => {
      Object.defineProperty(iframe, "contentWindow", { value: null });
      window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready", version: 1, url: FRAME.src }, origin: ORIGIN }));
    });
    await nextFrame();
    expect(hover().hidden).toBe(true);
  });

  /** The page's boxes, sent because they changed (no request id). */
  const pushBoxes = (win: Window, boxes: unknown[], extra: Record<string, unknown> = {}) =>
    act(async () => {
      const data = { type: "inspa:boxes", version: 1, requestId: "", scrollX: 0, scrollY: 0, width: 640, height: 400, boxes, ...extra };
      window.dispatchEvent(new MessageEvent("message", { data, origin: ORIGIN, source: win }));
    });
  const tag = () => screen.queryByTestId("editor-selbar-tag")?.textContent;

  it("a press made before the page's elements are known selects as soon as they are", async () => {
    const { win } = mount();
    vi.spyOn(win, "postMessage").mockImplementation(() => undefined);
    act(() => pointer("pointerdown", 310, 48));
    act(() => pointer("pointerup", 310, 48));
    await pushBoxes(win, [], { pending: true });
    await nextFrame();
    expect(tag()).not.toBe("StatusPill");
    await pushBoxes(win, BOXES);
    await nextFrame();
    expect(tag()).toBe("StatusPill");
  });

  it("the selection stays while the page's elements wait for their source again, and clears once it is really gone", async () => {
    const { win } = mount();
    await answerBoxes(win);
    act(() => pointer("pointerdown", 310, 48));
    act(() => pointer("pointerup", 310, 48));
    const wait = () => act(() => new Promise<void>((r) => setTimeout(r, 700)));
    await pushBoxes(win, [], { pending: true });
    await wait();
    expect(tag()).toBe("StatusPill");
    await pushBoxes(win, BOXES.slice(0, 1));
    await wait();
    expect(tag()).not.toBe("StatusPill");
  });
  it("an element that is gone is picked again by a reload of the editor, but not after a press elsewhere", async () => {
    const { win } = mount();
    await answerBoxes(win);
    // The page answers every ask, so the press is over before the element goes.
    vi.mocked(win.postMessage).mockImplementation((m: { type?: string; requestId?: string }) => {
      if (m.type === "inspa:get-boxes") setTimeout(() => void pushBoxes(win, BOXES, { requestId: m.requestId }), 0);
    });
    act(() => pointer("pointerdown", 310, 48));
    act(() => pointer("pointerup", 310, 48));
    await act(() => new Promise<void>((r) => setTimeout(r, 50)));
    vi.mocked(win.postMessage).mockImplementation(() => undefined);
    await pushBoxes(win, []);
    await act(() => new Promise<void>((r) => setTimeout(r, 700)));
    expect(tag()).not.toBe("StatusPill");
    expect(localStorage.getItem("inspa:last-selection")).toContain("StatusPill.tsx:3:10");
    act(() => void screen.getByTestId("editor-canvas").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 1000, clientY: 800 })));
    expect(localStorage.getItem("inspa:last-selection")).toBeNull();
    await pushBoxes(win, BOXES);
    await nextFrame();
    expect(tag()).not.toBe("StatusPill");
  });
});
