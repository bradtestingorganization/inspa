// Focus on the canvas (Ink v8): the focused screen's live frame is handed to the editor and back without a reload,
// the canvas never scrolls under it, and scrolling in focus stops at the screen's edges.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAMERA_SETTLE_MS, Canvas } from "./Canvas.js";
import { type Camera, defaultDoc, type WorkspaceDoc } from "./canvasModel.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { createViewStore, ViewScope } from "./stores/viewStore.js";

afterEach(cleanup);

const APP = "http://localhost:5173/";
type Hosting = { id: string; src?: string | null; area?: () => DOMRect | null; full?: boolean; areaElement?: () => Element | null } | null;

let setHosting: (h: Hosting) => void = () => undefined;
let camera: Camera | null = null;

/** The canvas's view store, starting at `start`: `camera` follows the store's camera, `cameraSets` counts its changes. */
function watchCamera(start: Camera) {
  const store = createViewStore({ camera: start });
  camera = start;
  store.subscribe((s, prev) => {
    if (s.camera === prev.camera) return;
    cameraSets++;
    camera = s.camera;
  });
  return store;
}

function Harness({ initial }: { initial?: WorkspaceDoc }) {
  const [doc, setDoc] = useState(initial ?? defaultDoc());
  const [store] = useState(() => watchCamera({ x: 0, y: 0, zoom: 0.5 }));
  const [hosting, set] = useState<Hosting>(null);
  setHosting = set;
  return (
    <ViewScope store={store}>
      <Canvas
        appUrl={APP}
        doc={doc}
        onChange={setDoc}
        routes={[]}
        onOpen={vi.fn()}
        hosting={hosting}
        onHost={(h) => {
          handedSize = h ? { w: h.w, h: h.h } : null;
        }}
      />
    </ViewScope>
  );
}
let cameraSets = 0;
let handedSize: { w: number; h: number } | null = null;

/** Where the editor leaves the canvas clear: 1000 × 700 from the canvas's top left. */
const area = () => ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

const frame = () => screen.getByTestId("canvas-screen").querySelector("iframe")!;

/** The frame says which page it is on, as the overlay does on `inspa:ready` / `inspa:route`. */
function frameSays(f: HTMLIFrameElement, url: string) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:route", version: PROTOCOL_VERSION, url }, source: f.contentWindow }));
  });
}

describe("focus on the canvas keeps the screen's live frame", () => {
  it("hands the frame to the editor and back without reloading it", () => {
    render(<Harness />);
    const f = frame();
    expect(f.getAttribute("src")).toBe(APP);

    // Focused: the editor names the page the frame is on (its query in another order counts as the same page).
    act(() => setHosting({ id: "s1", src: null, area }));
    expect(frame()).toBe(f);
    expect(f.getAttribute("src")).toBe(APP);
    expect(f.title).toBe("Your app");

    // The app moved inside the frame; the editor then names that page: the frame is already there, so it stays.
    frameSays(f, `${APP}invoices?b=2&a=1`);
    act(() => setHosting({ id: "s1", src: `${APP}invoices?a=1&b=2`, area }));
    expect(frame()).toBe(f);
    expect(f.getAttribute("src")).toBe(APP);

    // Out of focus again: the same element, the same src (no reload, its state kept).
    act(() => setHosting(null));
    expect(frame()).toBe(f);
    expect(f.getAttribute("src")).toBe(APP);
  });

  it("moves the frame only to a page the editor asks for that it is not on", () => {
    render(<Harness />);
    const f = frame();
    act(() => setHosting({ id: "s1", src: `${APP}?state=empty`, area }));
    expect(frame()).toBe(f);
    expect(f.getAttribute("src")).toBe(`${APP}?state=empty`);
  });
});

describe("the canvas under a focused screen", () => {
  it("never scrolls: a scroll from a focused frame or scrollIntoView is put back", () => {
    render(<Harness />);
    const space = screen.getByTestId("canvas-space");
    space.scrollTop = 240;
    space.scrollLeft = 12;
    fireEvent.scroll(space);
    expect(space.scrollTop).toBe(0);
    expect(space.scrollLeft).toBe(0);
  });

  it("fits the whole screen where the editor leaves the canvas clear, and scrolling stops at its edges", () => {
    render(<Harness />);
    act(() => setHosting({ id: "s1", src: null, area }));
    // 1280 × 800 in 1000 × 700: as wide as fits with 48px each side (0.70), its top 24px down, centred across.
    expect(camera).toEqual({ zoom: 0.7, x: 52, y: 24 });
    const space = screen.getByTestId("canvas-space");
    // Scrolling down a long way: the screen (560px tall, inside 24..676) stops with its bottom 24px from the end.
    fireEvent.wheel(space, { deltaY: 5000 });
    expect(camera!.y).toBe(24);
    fireEvent.wheel(space, { deltaY: -5000 });
    expect(camera!.y).toBe(676 - 560);
    fireEvent.wheel(space, { deltaX: 5000 });
    expect(camera!.x).toBe(24);
  });

  it("flies in by moving the layer on animation frames, and hands React the camera once, on landing", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const w = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const h = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    try {
      render(<Harness />);
      const layer = screen.getByTestId("canvas-layer");
      const before = cameraSets;
      act(() => setHosting({ id: "s1", src: null, area }));
      const run = (now: number) => act(() => void frames.splice(0).forEach((cb) => cb(now)));
      run(0);
      run(100);
      run(200);
      // Mid-flight: the layer moved (and is marked), React's camera did not.
      expect(cameraSets).toBe(before);
      expect(layer.hasAttribute("data-tweening")).toBe(true);
      expect(layer.style.transform).not.toBe("translate(0px, 0px) scale(0.5)");
      run(420);
      expect(cameraSets).toBe(before + 1);
      expect(camera).toEqual({ zoom: 0.7, x: 52, y: 24 });
      expect(layer.hasAttribute("data-tweening")).toBe(false);
      expect(layer.style.transform).toBe("translate(52px, 24px) scale(0.7)");
    } finally {
      w.mockRestore();
      h.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("scrolls freely again once out of focus", () => {
    vi.useFakeTimers();
    try {
      render(<Harness />);
      const space = screen.getByTestId("canvas-space");
      // A trackpad's scroll (a little sideways: a mouse wheel would zoom).
      fireEvent.wheel(space, { deltaX: 1, deltaY: 5000 });
      // Drawn on the layer at once; React's camera follows once the canvas has been still for CAMERA_SETTLE_MS.
      expect(screen.getByTestId("canvas-layer").style.transform).toBe("translate(-1px, -5000px) scale(0.5)");
      act(() => void vi.advanceTimersByTime(CAMERA_SETTLE_MS));
      expect(camera!.y).toBe(-5000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("full screen in focus", () => {
  it("resizes the same frame to the clear area at 1:1, and back, with no reload", () => {
    render(<Harness />);
    const f = frame();
    act(() => setHosting({ id: "s1", src: null, area }));
    expect(f.style.width).toBe("1280px");

    act(() => setHosting({ id: "s1", src: null, area, full: true }));
    // The screen's body (0, 0 on the canvas) on the area's top left, at zoom 1, the frame as big as the area.
    expect(camera).toEqual({ zoom: 1, x: 0, y: 0 });
    expect(frame()).toBe(f);
    expect(f.getAttribute("src")).toBe(APP);
    expect(f.style.width).toBe("1000px");
    expect(f.style.height).toBe("700px");
    expect(screen.getByTestId("frame-box").style.height).toBe("700px");
    // The editor lays its layers (selection, element bar) over a frame of that size.
    expect(handedSize).toEqual({ w: 1000, h: 700 });
    expect(screen.getByTestId("canvas-under-editor").hasAttribute("data-full")).toBe(true);
    expect(screen.getByTestId("canvas-screen").hasAttribute("data-full")).toBe(true);

    // The camera stays put: the app scrolls in its own frame, never the canvas.
    fireEvent.wheel(screen.getByTestId("canvas-space"), { deltaY: 5000 });
    expect(camera).toEqual({ zoom: 1, x: 0, y: 0 });

    // Out of full screen: the screen's own size again, fitted as before, the same frame on the same page.
    act(() => setHosting({ id: "s1", src: null, area, full: false }));
    expect(camera).toEqual({ zoom: 0.7, x: 52, y: 24 });
    expect(frame()).toBe(f);
    expect(f.getAttribute("src")).toBe(APP);
    expect(f.style.width).toBe("1280px");
    expect(f.style.height).toBe("800px");
    expect(handedSize).toEqual({ w: 1280, h: 800 });
    expect(screen.getByTestId("canvas-under-editor").hasAttribute("data-full")).toBe(false);
  });

  it("enters full screen at once on a screen focused while it is on", () => {
    render(<Harness />);
    act(() => setHosting({ id: "s1", src: null, area, full: true }));
    expect(camera).toEqual({ zoom: 1, x: 0, y: 0 });
    expect(frame().style.width).toBe("1000px");
  });

  it("fills the area again when it resizes (the window, a panel collapsed or dragged)", () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          observers.push(() => cb());
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      let box = area();
      const el = document.createElement("div");
      render(<Harness />);
      act(() => setHosting({ id: "s1", src: null, area: () => box, areaElement: () => el, full: true }));
      expect(frame().style.width).toBe("1000px");
      // The left panel collapsed: the area starts 200px further left and is 200px wider.
      box = { ...box, left: -200, x: -200, width: 1200 } as DOMRect;
      act(() => observers.forEach((o) => o()));
      expect(frame().style.width).toBe("1200px");
      expect(camera).toEqual({ zoom: 1, x: -200, y: 0 });
      expect(handedSize).toEqual({ w: 1200, h: 700 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
