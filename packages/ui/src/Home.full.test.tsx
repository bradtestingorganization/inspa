// Full screen in focus: the frame header's toggle and F turn it on and off, Esc leaves it before it leaves focus, the
// choice is kept for the session, and the focused screen's frame is never reloaded by any of it.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { Home } from "./Home.js";

const APP = "http://localhost:5173";
const doc: WorkspaceDoc = { schemaVersion: 2, screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] };

const api = (): InspaApi => ({
  getConfig: vi.fn(async () => ({ appUrl: APP })),
  edit: vi.fn(),
  getWorkspace: vi.fn(async () => ({ workspace: doc })),
  saveWorkspace: vi.fn(async (d) => d),
});

beforeEach(() => {
  // The editor's clear area (its canvas column, between the panels, under the frame header, above the dock): 900 × 600.
  const real = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".ip-focus-editor .ip-canvas-scroll")) return { left: 240, top: 90, width: 900, height: 600, right: 1140, bottom: 690, x: 240, y: 90, toJSON: () => ({}) } as DOMRect;
    return real.call(this);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

async function focusScreen() {
  const scr = await screen.findByTestId("canvas-screen");
  const f = await waitFor(() => {
    const el = scr.querySelector("iframe");
    if (!el) throw new Error("no frame yet");
    return el;
  });
  fireEvent.doubleClick(scr);
  expect(await screen.findByTitle("Your app")).toBe(f);
  await act(async () => {});
  await act(async () => {});
  return f;
}

const isFull = () => screen.getByTestId("canvas-under-editor").hasAttribute("data-full");

describe("full screen in focus", () => {
  it("toggles from the frame header without reloading the frame, sized to the clear area", async () => {
    render(<Home api={api()} search="" />);
    const f = await focusScreen();
    const src = f.getAttribute("src");
    const toggle = await screen.findByTestId("full-screen");
    expect(toggle.title).toBe("Full screen (F)");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(toggle);
    await waitFor(() => expect(isFull()).toBe(true));
    expect(screen.getByTestId("full-screen").getAttribute("aria-pressed")).toBe("true");
    expect(f.style.width).toBe("900px");
    expect(f.style.height).toBe("600px");
    expect(f.isConnected).toBe(true);
    expect(f.getAttribute("src")).toBe(src);

    fireEvent.click(screen.getByTestId("full-screen"));
    await waitFor(() => expect(isFull()).toBe(false));
    expect(f.style.width).toBe("1280px");
    expect(f.getAttribute("src")).toBe(src);
  });

  it("F toggles it; Esc leaves full screen first, then focus", async () => {
    render(<Home api={api()} search="" />);
    const f = await focusScreen();
    fireEvent.keyDown(window, { key: "f" });
    await waitFor(() => expect(isFull()).toBe(true));
    fireEvent.keyDown(window, { key: "f" });
    await waitFor(() => expect(isFull()).toBe(false));
    fireEvent.keyDown(window, { key: "f" });
    await waitFor(() => expect(isFull()).toBe(true));

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(isFull()).toBe(false));
    expect(screen.getByTestId("focus-editor")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("focus-editor")).toBeNull());
    expect(f.isConnected).toBe(true);
  });

  it("F in a text field types, and leaves full screen alone", async () => {
    render(<Home api={api()} search="" />);
    await focusScreen();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: "f" });
    await act(async () => {});
    expect(isFull()).toBe(false);
    input.remove();
  });

  it("is kept for the session: the next screen focused opens in full screen", async () => {
    render(<Home api={api()} search="" />);
    await focusScreen();
    fireEvent.click(await screen.findByTestId("full-screen"));
    await waitFor(() => expect(isFull()).toBe(true));
    // Leave focus with the button (Esc would leave full screen first).
    fireEvent.click(screen.getByTestId("exit-focus"));
    await waitFor(() => expect(screen.queryByTestId("focus-editor")).toBeNull());
    expect(sessionStorage.getItem("inspa.focus.full")).toBe("1");

    const f = await focusScreen();
    await waitFor(() => expect(isFull()).toBe(true));
    expect(f.style.width).toBe("900px");
  });
});
