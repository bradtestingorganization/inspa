// Zooming and panning the canvas (founder: "everything still reloads on zoom", "zoom animation isn't smooth", "ctrl is
// not great with web browser", "preload the damn screens"): every screen's frame starts when the canvas opens (a few
// at a time, behind one loading screen) and is never remounted; a wheel or drag move is drawn on the layer without
// React and handed to React once, when it rests; a mouse wheel zooms, a trackpad pans and pinches; the zoom keys work
// with or without Ctrl/⌘ and never zoom the page. The browser side (frame times, reload counts with a real app) is
// measured by scripts/canvas-zoom-perf.mjs.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Profiler, useState } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOT_WAIT_MS, CAMERA_SETTLE_MS, Canvas, FRAME_LOAD_WAIT_MS } from "./Canvas.js";
import { loadConcurrency } from "./canvasLoad.js";
import { LOADING_FADE_MS } from "./CanvasLoading.js";
import { type Camera, defaultDoc, type Screen, type WorkspaceDoc } from "./canvasModel.js";
import { createViewStore, ViewScope } from "./stores/viewStore.js";

const APP = "http://localhost:5173/";
const row = (n: number): Screen[] => Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, route: "/", viewport: "desktop", x: i * 1400, y: 0, w: 1280, h: 800 }));

let camera: Camera | null = null;
let cameraSets = 0;
let canvasRenders = 0;

/** The machine these tests pretend to be: 10 cores, so 5 frames load at once (loadConcurrency). */
const CORES = 10;
const MAX_LOADING = loadConcurrency(CORES);

function Harness({ start, screens = row(4), shots = false }: { start: Camera; screens?: Screen[]; shots?: boolean }) {
  const [doc, setDoc] = useState<WorkspaceDoc>({ ...defaultDoc(), screens });
  const [store] = useState(() => {
    const s = createViewStore({ camera: start });
    camera = start;
    s.subscribe((next, prev) => {
      if (next.camera === prev.camera) return;
      cameraSets++;
      camera = next.camera;
    });
    return s;
  });
  return (
    <ViewScope store={store}>
      {/* Counts the canvas's own renders: it reads the camera itself, so a camera change renders it, not this harness. */}
      <Profiler id="canvas" onRender={() => void canvasRenders++}>
        <Canvas
          appUrl={APP}
          doc={doc}
          onChange={setDoc}
          routes={[]}
          onOpen={vi.fn()}
          {...(shots ? { shotUrl: (q: { route: string; v: string; cachedOnly?: boolean | undefined }) => `/shot?route=${q.route}&v=${q.v}${q.cachedOnly ? "&cache=only" : ""}` } : {})}
        />
      </Profiler>
    </ViewScope>
  );
}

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

const layer = () => screen.getByTestId("canvas-layer");
const space = () => screen.getByTestId("canvas-space");
const frames = () => [...document.querySelectorAll<HTMLIFrameElement>("iframe.ip-screen-frame")];
const frameOf = (id: string) => document.querySelector(`[data-screen="${id}"] iframe`);
const rest = () => act(() => void vi.advanceTimersByTime(CAMERA_SETTLE_MS));
/** Every frame says it loaded, as the browser does. */
const loadAll = () => frames().forEach((f) => fireEvent.load(f));

beforeEach(() => {
  Object.defineProperty(navigator, "hardwareConcurrency", { configurable: true, get: () => CORES });
  vi.useFakeTimers();
  camera = null;
  cameraSets = 0;
  canvasRenders = 0;
  // The canvas measures itself (jsdom has no layout): 1600 × 1000.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(1000);
});
afterEach(() => {
  delete (navigator as unknown as { hardwareConcurrency?: number }).hardwareConcurrency;
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("preload", () => {
  it("starts every screen's frame, a few at a time, behind one loading screen that goes once they have loaded", () => {
    render(<Harness start={{ x: 0, y: 0, zoom: 1 }} screens={row(8)} />);
    // Off screen too (only s1 and s2 are in view at 100%), MAX_LOADING at a time, nearest the view first.
    expect(frames()).toHaveLength(MAX_LOADING);
    expect(frameOf("s1")).not.toBeNull();
    expect(screen.getByTestId("canvas-loading").textContent).toContain("Loading 0 of 8 screens");
    // Every screen is at its place from the start: a dither ghost until its frame (or kept shot) is there.
    expect(document.querySelectorAll(".ip-screen-ghost")).toHaveLength(8);
    // The Progress row: one block per screen, none done yet.
    expect(document.querySelectorAll(".ip-canvas-loading-blocks > span")).toHaveLength(8);
    expect(document.querySelectorAll(".ip-canvas-loading-blocks > span[data-done]")).toHaveLength(0);
    act(() => loadAll());
    expect(frames()).toHaveLength(8);
    expect(screen.getByTestId("canvas-loading").textContent).toContain(`Loading ${MAX_LOADING} of 8`);
    expect(document.querySelectorAll(".ip-canvas-loading-blocks > span[data-done]")).toHaveLength(MAX_LOADING);
    act(() => loadAll());
    // It fades out (no longer says it is loading), then goes; the ghosts go once each frame has faded in.
    expect(screen.queryByTestId("canvas-loading")).toBeNull();
    expect(screen.getByTestId("canvas-loading-leaving").dataset.leaving).toBe("true");
    act(() => void vi.advanceTimersByTime(LOADING_FADE_MS));
    expect(screen.queryByTestId("canvas-loading-leaving")).toBeNull();
    expect(document.querySelectorAll(".ip-screen-ghost")).toHaveLength(0);
  });

  it("goes as soon as every screen shows its kept screenshot; the frames load under them, said in a note that covers nothing", () => {
    render(<Harness start={{ x: 0, y: 0, zoom: 0.1 }} screens={row(8)} shots />);
    expect(screen.getByTestId("canvas-loading")).toBeTruthy();
    const shots = () => [...document.querySelectorAll<HTMLImageElement>("img.ip-screen-shot")];
    // As the canvas opens, only kept shots are asked for (the headless browser does not compete with the frames).
    expect(shots().length).toBe(8);
    expect(shots().every((img) => img.src.includes("cache=only"))).toBe(true);
    act(() => shots().forEach((img) => fireEvent.load(img)));
    expect(screen.queryByTestId("canvas-loading")).toBeNull();
    expect(screen.getByTestId("canvas-loading-note").textContent).toContain("Live 0 of 8");
    // The frames under the shots are invisible until they have loaded: no white flash.
    expect(frames().every((f) => f.dataset.loading === "true")).toBe(true);
    act(() => loadAll());
    act(() => loadAll());
    expect(frames()).toHaveLength(8);
    expect(screen.queryByTestId("canvas-loading-note")).toBeNull();
  });

  it("a frame that never loads gives its turn up, and the loading screen never hangs", () => {
    render(<Harness start={{ x: 0, y: 0, zoom: 1 }} screens={row(7)} />);
    expect(frames()).toHaveLength(MAX_LOADING);
    act(() => void vi.advanceTimersByTime(FRAME_LOAD_WAIT_MS));
    expect(frames()).toHaveLength(7);
    act(() => void vi.advanceTimersByTime(BOOT_WAIT_MS));
    expect(screen.queryByTestId("canvas-loading")).toBeNull();
  });

  it("keeps every frame (the same element) through a zoom deep into one screen, far out, and back", () => {
    render(<Harness start={{ x: 40, y: 100, zoom: 0.25 }} />);
    act(() => loadAll());
    const before = row(4).map((s) => frameOf(s.id));
    expect(before.every(Boolean)).toBe(true);
    for (let i = 0; i < 14; i++) fireEvent.wheel(space(), { deltaY: -10, ctrlKey: true, clientX: 200, clientY: 200 });
    rest();
    expect(camera!.zoom).toBeGreaterThan(0.9);
    for (let i = 0; i < 30; i++) fireEvent.wheel(space(), { deltaY: 10, ctrlKey: true, clientX: 800, clientY: 500 });
    rest();
    expect(camera!.zoom).toBeLessThan(0.2);
    // Panned far away, then back.
    act(() => void vi.advanceTimersByTime(1000));
    fireEvent.wheel(space(), { deltaX: 40, deltaY: 30000 });
    rest();
    act(() => void vi.advanceTimersByTime(1000));
    fireEvent.wheel(space(), { deltaX: -40, deltaY: -30000 });
    rest();
    expect(row(4).map((s) => frameOf(s.id))).toEqual(before);
    expect(frames().every((f) => !f.hasAttribute("data-loading"))).toBe(true);
  });
});

describe("canvas zoom and pan", () => {
  it("draws a pinch on the layer and tells React once, when it rests", () => {
    render(<Harness start={{ x: 0, y: 0, zoom: 0.3 }} />);
    const renders = canvasRenders;
    for (let i = 0; i < 30; i++) fireEvent.wheel(space(), { deltaY: -4, ctrlKey: true, clientX: 800, clientY: 500 });
    // Not one React render of the canvas for 30 wheel events.
    expect(cameraSets).toBe(0);
    expect(canvasRenders).toBe(renders);
    expect(layer().hasAttribute("data-moving")).toBe(true);
    const zoom = 0.3 * Math.exp(0.04 * 30);
    expect(screen.getByTestId("canvas-zoom").textContent).toBe(`${Math.round(zoom * 100)}%`);
    // Each title is held at its size on screen by its own scale (titleScale is 1/zoom here, clamped).
    const title = screen.getAllByTestId("canvas-screen-title")[0]!;
    expect(Number(title.style.scale)).toBeGreaterThan(0);
    expect(Number(title.style.scale)).toBeLessThan(1);
    rest();
    expect(title.style.scale).toBe("");
    expect(cameraSets).toBe(1);
    expect(camera!.zoom).toBeCloseTo(zoom, 6);
    // At rest at once: no second wait before the screens are drawn sharp again.
    expect(layer().hasAttribute("data-moving")).toBe(false);
    expect(layer().hasAttribute("data-tweening")).toBe(false);
  });

  it("a mouse wheel zooms at the pointer with no key held; a trackpad's scroll pans", () => {
    render(<Harness start={{ x: 0, y: 0, zoom: 0.5 }} />);
    // A notch: 100px straight down, no sideways: about 15% out, the point under the pointer stays put.
    fireEvent.wheel(space(), { deltaY: 100, clientX: 400, clientY: 300 });
    rest();
    expect(camera!.zoom).toBeCloseTo(0.5 * Math.exp(-0.16), 6);
    expect((400 - camera!.x) / camera!.zoom).toBeCloseTo(800, 6);
    // A notch in lines (Firefox): zooms too.
    act(() => void vi.advanceTimersByTime(1000));
    const z = camera!.zoom;
    fireEvent.wheel(space(), { deltaY: -3, deltaMode: 1, clientX: 400, clientY: 300 });
    rest();
    expect(camera!.zoom).toBeGreaterThan(z);
    // A trackpad: small steps, some sideways: pans, same zoom (a big step in the same stream pans too).
    act(() => void vi.advanceTimersByTime(1000));
    const at = camera!;
    fireEvent.wheel(space(), { deltaX: 3, deltaY: 12.5, clientX: 400, clientY: 300 });
    fireEvent.wheel(space(), { deltaX: 0, deltaY: 60, clientX: 400, clientY: 300 });
    rest();
    expect(camera).toEqual({ x: at.x - 3, y: at.y - 72.5, zoom: at.zoom });
  });

  it("reads the camera from its view scope and writes it back there, rendering itself and not its caller (#15)", () => {
    const store = createViewStore({ camera: { x: 0, y: 0, zoom: 0.5 } });
    let callerRenders = 0;
    function Caller() {
      callerRenders++;
      return (
        <ViewScope store={store}>
          <Canvas appUrl={APP} doc={{ ...defaultDoc(), screens: row(2) }} onChange={vi.fn()} routes={[]} onOpen={vi.fn()} />
        </ViewScope>
      );
    }
    render(<Caller />);
    const before = callerRenders;
    // Set from outside (the focused editor's zoom does this): the canvas draws it.
    act(() => store.getState().setCamera({ x: 40, y: 20, zoom: 0.25 }));
    expect(layer().style.transform).toBe("translate(40px, 20px) scale(0.25)");
    expect(screen.getByTestId("canvas-zoom").textContent).toBe("25%");
    // Set by the canvas: a zoom step lands in the store once it has animated there.
    fireEvent.click(screen.getByTestId("canvas-zoom-in"));
    act(() => void vi.advanceTimersByTime(1000));
    expect(store.getState().camera!.zoom).toBeCloseTo(0.25 * 1.25, 6);
    expect(callerRenders).toBe(before);
  });

  it("drag pans the layer directly and hands the camera over when the drag rests", () => {
    render(<Harness start={{ x: 0, y: 0, zoom: 0.5 }} />);
    fireEvent.pointerDown(space(), { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(space(), { clientX: 150, clientY: 130, pointerId: 1 });
    fireEvent.pointerMove(space(), { clientX: 200, clientY: 160, pointerId: 1 });
    expect(cameraSets).toBe(0);
    expect(layer().style.transform).toBe("translate(100px, 60px) scale(0.5)");
    fireEvent.pointerUp(space(), { pointerId: 1 });
    rest();
    expect(camera).toEqual({ x: 100, y: 60, zoom: 0.5 });
    expect(cameraSets).toBe(1);
  });

  it("zoom keys: + − 0, Shift+1 to fit, and Ctrl/⌘ + = − 0 zoom the canvas, never the page", () => {
    render(<Harness start={{ x: 0, y: 0, zoom: 0.4 }} />);
    fireEvent.keyDown(space(), { key: "+" });
    fireEvent.keyDown(space(), { key: "+" });
    act(() => void vi.advanceTimersByTime(1000));
    expect(camera!.zoom).toBeCloseTo(0.4 * 1.25 * 1.25, 6);
    fireEvent.keyDown(space(), { key: "-" });
    act(() => void vi.advanceTimersByTime(1000));
    expect(camera!.zoom).toBeCloseTo(0.4 * 1.25, 6);
    fireEvent.keyDown(space(), { key: "0", code: "Digit0" });
    act(() => void vi.advanceTimersByTime(1000));
    expect(camera!.zoom).toBe(1);
    fireEvent.keyDown(space(), { key: "!", code: "Digit1", shiftKey: true });
    act(() => void vi.advanceTimersByTime(1000));
    expect(camera!.zoom).toBeLessThan(0.5);
    // Ctrl + = anywhere on the canvas home: the canvas zooms, and the browser is told not to.
    const ctrlPlus = new KeyboardEvent("keydown", { key: "=", code: "Equal", ctrlKey: true, bubbles: true, cancelable: true });
    const fit = camera!.zoom;
    act(() => void document.body.dispatchEvent(ctrlPlus));
    act(() => void vi.advanceTimersByTime(1000));
    expect(ctrlPlus.defaultPrevented).toBe(true);
    expect(camera!.zoom).toBeCloseTo(fit * 1.25, 6);
    const ctrlZero = new KeyboardEvent("keydown", { key: "0", code: "Digit0", metaKey: true, bubbles: true, cancelable: true });
    act(() => void document.body.dispatchEvent(ctrlZero));
    act(() => void vi.advanceTimersByTime(1000));
    expect(ctrlZero.defaultPrevented).toBe(true);
    expect(camera!.zoom).toBe(1);
  });

  it("the zoom control: − and + step, the menu goes to 50 / 100 / 200% and lists the gestures", () => {
    render(<Harness start={{ x: 0, y: 0, zoom: 0.4 }} />);
    fireEvent.click(screen.getByTestId("canvas-zoom-in"));
    act(() => void vi.advanceTimersByTime(1000));
    expect(camera!.zoom).toBeCloseTo(0.5, 6);
    fireEvent.click(screen.getByTestId("canvas-zoom-out"));
    act(() => void vi.advanceTimersByTime(1000));
    expect(camera!.zoom).toBeCloseTo(0.4, 6);
    expect(screen.getByTestId("canvas-zoom-help").textContent).toContain("Mouse wheel: zoom at the pointer");
    fireEvent.click(screen.getByRole("button", { name: "Zoom to 200%", hidden: true }));
    act(() => void vi.advanceTimersByTime(1000));
    expect(camera!.zoom).toBe(2);
  });
});
