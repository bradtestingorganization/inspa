import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { CHROME_FAILED, DEFAULT_FAILED } from "./checkInChrome.js";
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

  it("in the desktop window, when Chrome won't open, says only that and offers the default browser", async () => {
    const invoke = vi.fn(async (_cmd: string, args: { with?: string }) => {
      if (args.with === "chrome") throw new Error("no such app");
    });
    (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
    renderCanvas();
    fireEvent.click(screen.getByTestId("screen-more-a"));
    fireEvent.click(screen.getByTestId("check-in-chrome-a"));
    const note = await screen.findByTestId("check-in-chrome-note");
    expect(note.textContent).toContain(CHROME_FAILED);
    expect(note.textContent).not.toMatch(/install/i);
    fireEvent.click(screen.getByRole("button", { name: "Open in default browser" }));
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("plugin:opener|open_url", { url: "http://localhost:5173/" }));
    await waitFor(() => expect(screen.queryByTestId("check-in-chrome-note")).toBeNull());
  });

  it("when the desktop opener is refused for every call, the default-browser fallback shows a failure sentence", async () => {
    // The editor page's IPC isn't granted the opener (only dialog:allow-open): every invoke rejects.
    const invoke = vi.fn(async () => Promise.reject(new Error("plugin:opener|open_url not allowed")));
    (window as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
    renderCanvas();
    fireEvent.click(screen.getByTestId("screen-more-a"));
    fireEvent.click(screen.getByTestId("check-in-chrome-a"));
    expect((await screen.findByTestId("check-in-chrome-note")).textContent).toContain(CHROME_FAILED);
    fireEvent.click(screen.getByRole("button", { name: "Open in default browser" }));
    await waitFor(() => expect(screen.getByTestId("check-in-chrome-note").textContent).toContain(DEFAULT_FAILED));
    expect(invoke).toHaveBeenLastCalledWith("plugin:opener|open_url", { url: "http://localhost:5173/" });
    expect(screen.queryByRole("button", { name: "Open in default browser" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("check-in-chrome-note")).toBeNull();
  });
});
