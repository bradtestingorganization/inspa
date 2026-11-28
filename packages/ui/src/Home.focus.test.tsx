// Focus on the canvas (Ink v8): opening a screen hands its running frame to the editor as it is. The editor works
// out its own page for the frame (the screen's route, without the screen's data state): that must not reload it.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { Home } from "./Home.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const doc: WorkspaceDoc = { schemaVersion: 2, screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, dataState: "loading" }] };

const api = (): InspaApi => ({
  getConfig: vi.fn(async () => ({ appUrl: APP })),
  edit: vi.fn(),
  getWorkspace: vi.fn(async () => ({ workspace: doc })),
  saveWorkspace: vi.fn(async (d) => d),
});

describe("focusing a screen keeps its live frame", () => {
  it("opens the editor on the same frame element and page, with no reload, and leaves it so", async () => {
    render(<Home api={api()} search="" />);
    const scr = await screen.findByTestId("canvas-screen");
    const f = await waitFor(() => {
      const el = scr.querySelector("iframe");
      if (!el) throw new Error("no frame yet");
      return el;
    });
    const src = f.getAttribute("src");
    expect(src).toContain("/invoices?");

    fireEvent.doubleClick(scr);
    expect(await screen.findByTitle("Your app")).toBe(f);
    // Let the editor resolve the app's URL and work out its page.
    await act(async () => {});
    await act(async () => {});
    expect(screen.getByTestId("canvas-under-editor")).toBeTruthy();
    expect(f.isConnected).toBe(true);
    expect(f.getAttribute("src")).toBe(src);

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("focus-editor")).toBeNull());
    expect(f.isConnected).toBe(true);
    expect(f.getAttribute("src")).toBe(src);
  });

  it("shows no loading sheet and no second frame on the way in, and the frame selects from its first click", async () => {
    render(<Home api={api()} search="" />);
    const scr = await screen.findByTestId("canvas-screen");
    const f = await waitFor(() => {
      const el = scr.querySelector("iframe");
      if (!el) throw new Error("no frame yet");
      return el;
    });
    const post = vi.spyOn(f.contentWindow!, "postMessage");
    // Anything the editor ever shows in its centre while focus opens: a "Connecting…" sheet, or a frame of its own.
    const seen = { connecting: false, frames: 1 };
    const watch = new MutationObserver(() => {
      if (document.body.textContent?.includes("Connecting…")) seen.connecting = true;
      seen.frames = Math.max(seen.frames, document.querySelectorAll("iframe").length);
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });

    fireEvent.doubleClick(scr);
    expect(await screen.findByTitle("Your app")).toBe(f);
    // The overlay is put in the editor's mode as soon as the editor has the frame, before any ready handshake: a click
    // there selects (it never reaches the app: a theme toggle, a link).
    expect(post.mock.calls.some(([m]) => (m as { type?: string; on?: boolean }).type === "inspa:mode" && (m as { on?: boolean }).on === true)).toBe(true);
    await act(async () => {});
    await act(async () => {});
    watch.disconnect();
    expect(seen.connecting).toBe(false);
    expect(seen.frames).toBe(1);
  });
});
