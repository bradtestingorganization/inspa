import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { NO_CHROME } from "./checkInChrome.js";
import { createViewStore, ViewScope } from "./stores/viewStore.js";

// #235: Check in Chrome in a screen's ⋯ menu opens it outside the editor at its route, size and theme.

const DOC: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "b", route: "/invoices", viewport: "phone", x: 1500, y: 300, w: 390, h: 844, theme: "dark" },
  ],
};

const renderCanvas = () =>
  render(
    <ViewScope store={createViewStore({ camera: { x: 0, y: 0, zoom: 0.5 } })}>
      <Canvas appUrl="http://localhost:5173/" doc={DOC} onChange={vi.fn()} routes={[]} onOpen={vi.fn()} mainUrl={null} />
    </ViewScope>,
  );

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as { __TAURI__?: unknown }).__TAURI__;
});

describe("Check in Chrome (#235)", () => {
  it("opens the screen's proxied route at its size and theme in a browser tab", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => ({}) as Window);
    renderCanvas();
    fireEvent.click(screen.getByTestId("screen-more-b"));
    fireEvent.click(screen.getByTestId("check-in-chrome-b"));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("http://localhost:5173/invoices?__inspa_theme=dark", "_blank", "popup,width=390,height=844");
  });

  it("in the desktop window without Chrome says so in one sentence and offers the default browser", async () => {
    const invoke = vi.fn(async (_cmd: string, args: { with?: string }) => {
      if (args.with === "chrome") throw new Error("no such app");
    });
    (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
    renderCanvas();
    fireEvent.click(screen.getByTestId("screen-more-a"));
    fireEvent.click(screen.getByTestId("check-in-chrome-a"));
    const note = await screen.findByTestId("check-in-chrome-note");
    expect(note.textContent).toContain(NO_CHROME);
    fireEvent.click(screen.getByRole("button", { name: "Open in default browser" }));
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("plugin:opener|open_url", { url: "http://localhost:5173/" }));
    expect(screen.queryByTestId("check-in-chrome-note")).toBeNull();
  });
});
