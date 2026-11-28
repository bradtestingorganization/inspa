// A System screen's screenshot is taken in the theme its app shows by itself (appTheme.ts): an app that keeps its own
// theme (a toggle saved in its localStorage) no longer flips between light and dark when a screen is focused (its shot,
// then its live frame) or left again.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAppTheme } from "./appTheme.js";
import { Canvas } from "./Canvas.js";
import { defaultDoc, setScreenSettings, type WorkspaceDoc } from "./canvasModel.js";
import type { CanvasShotQuery } from "./CanvasShot.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { ViewScope } from "./stores/viewStore.js";

const APP = "http://localhost:5173/";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  localStorage.clear();
});

function renderCanvas(doc: WorkspaceDoc) {
  const shotUrl = vi.fn((q: CanvasShotQuery) => `http://ui/api/canvas/shot?route=${q.route}&theme=${q.theme ?? ""}`);
  render(
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas appUrl={APP} doc={doc} onChange={vi.fn()} routes={[]} onOpen={vi.fn()} shotUrl={shotUrl} />
    </ViewScope>,
  );
  return shotUrl;
}

const frame = () => screen.getByTestId("canvas-screen").querySelector("iframe")!;
const shot = () => screen.getByTestId("canvas-screen-shot") as HTMLImageElement;

/** The frame's overlay reports its themes, as it does on hello and whenever the app switches its own theme. */
function themesFromFrame(current: string, forced: string | null = null) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "inspa:themes", version: PROTOCOL_VERSION, mechanisms: [], themes: ["light", "dark"], forced, current, properties: {} },
        source: frame().contentWindow,
      }),
    );
  });
}

describe("a System screen's shot takes the theme its app shows", () => {
  it("is shot in the theme the live app reports, and remembers it for the next visit", () => {
    renderCanvas(defaultDoc());
    expect(shot().getAttribute("src")).toMatch(/theme=$/);
    themesFromFrame("dark");
    expect(shot().getAttribute("src")).toContain("theme=dark");
    expect(readAppTheme(APP)).toBe("dark");
    cleanup();
    // The next visit asks for it straight away.
    renderCanvas(defaultDoc());
    expect(shot().getAttribute("src")).toContain("theme=dark");
  });

  it("keeps a screen's own forced theme, and ignores a frame whose theme the canvas forces", () => {
    const doc = setScreenSettings(defaultDoc(), "s1", { theme: "light" });
    renderCanvas(doc);
    themesFromFrame("light", "light");
    themesFromFrame("dark");
    expect(shot().getAttribute("src")).toContain("theme=light");
    expect(readAppTheme(APP)).toBeNull();
  });
});
