import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import { canvasShotPath, CanvasShot, type CanvasShotQuery } from "./CanvasShot.js";
import { defaultDoc } from "./canvasModel.js";
import { ViewScope } from "./stores/viewStore.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("canvasShotPath (#415)", () => {
  it("encodes the screen's route, size, theme, branch and cache key", () => {
    const url = new URL(canvasShotPath("", { route: "/invoices?state=empty", w: 390.4, h: 844, theme: "dark", branch: "main", v: "k-3" }), "http://x");
    expect(url.pathname).toBe("/api/canvas/shot");
    expect(Object.fromEntries(url.searchParams)).toEqual({ route: "/invoices?state=empty", w: "390", h: "844", theme: "dark", branch: "main", v: "k-3" });
  });
  it("asks for a kept shot only with cache=only (load perf)", () => {
    expect(canvasShotPath("http://h", { route: "/", w: 1280, h: 800, theme: "light", v: "s-0", cachedOnly: true })).toBe("http://h/api/canvas/shot?route=%2F&w=1280&h=800&theme=light&v=s-0&cache=only");
    expect(canvasShotPath("http://h", { route: "/", w: 1280, h: 800, theme: "light", v: "s-1", cachedOnly: false })).not.toContain("cache=");
  });
  it("leaves out the system theme and the session branch", () => {
    expect(canvasShotPath("http://h", { route: "/", w: 1280, h: 800, theme: null, branch: null, v: "1" })).toBe("http://h/api/canvas/shot?route=%2F&w=1280&h=800&v=1");
  });
  it("on the system theme, a viewer in dark mode gets a dark shot, so a click does not turn the screen dark", () => {
    const was = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("dark"), media: q })) as unknown as typeof window.matchMedia;
    try {
      expect(canvasShotPath("http://h", { route: "/", w: 1280, h: 800, theme: null, v: "1" })).toBe("http://h/api/canvas/shot?route=%2F&w=1280&h=800&scheme=dark&v=1");
      // A forced theme wins: the overlay forces it in the shot as in the frame.
      expect(canvasShotPath("http://h", { route: "/", w: 1280, h: 800, theme: "light", v: "1" })).not.toContain("scheme");
    } finally {
      window.matchMedia = was;
    }
  });
});

describe("CanvasShot (#415)", () => {
  it("is hidden until it loads, and gone if it can't", () => {
    const loaded = vi.fn();
    const { rerender } = render(<CanvasShot src="/a.png" title="Home" onLoaded={loaded} />);
    const img = screen.getByTestId("canvas-screen-shot");
    expect(img.dataset.loaded).toBeUndefined();
    fireEvent.load(img);
    expect(loaded).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("canvas-screen-shot").dataset.loaded).toBe("true");
    rerender(<CanvasShot src="/b.png" title="Home" />);
    expect(screen.getByTestId("canvas-screen-shot").dataset.loaded).toBeUndefined();
    fireEvent.error(screen.getByTestId("canvas-screen-shot"));
    expect(screen.queryByTestId("canvas-screen-shot")).toBeNull();
  });

  it("zoomed out to snapshots, a screen shows its screenshot and runs no frame; a reload re-shoots", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    const doc = defaultDoc();
    doc.screens = [{ ...doc.screens[0]!, theme: "dark" }];
    const asked: CanvasShotQuery[] = [];
    const shotUrl = (q: CanvasShotQuery) => {
      asked.push(q);
      return canvasShotPath("", q);
    };
    const props = {
      appUrl: "http://localhost:5173/",
      doc,
      onChange: vi.fn(),
      routes: [],
      onOpen: vi.fn(),
      shotUrl,
    };
    // 15 to 40% (E03 SH-3): the screenshot stands for the screen; no frame runs.
    const camera = { x: 0, y: 0, zoom: 0.25 };
    const { rerender } = render(
      <ViewScope init={{ camera }}>
        <Canvas {...props} reloadKey={0} />
      </ViewScope>,
    );
    expect(screen.queryByTitle("Screen /")).toBeNull();
    const src = screen.getByTestId("canvas-screen-shot").getAttribute("src")!;
    expect(src).toContain("/api/canvas/shot?route=%2F&w=1280&h=800&theme=dark");
    expect(asked.at(-1)).toMatchObject({ route: "/", w: 1280, h: 800, theme: "dark", branch: null });
    rerender(
      <ViewScope init={{ camera }}>
        <Canvas {...props} reloadKey={1} />
      </ViewScope>,
    );
    expect(screen.getByTestId("canvas-screen-shot").getAttribute("src")).not.toBe(src);
  });
});
