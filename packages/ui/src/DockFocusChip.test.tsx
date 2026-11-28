// The dock's focus chip (Ink Dock): in focus the dock starts with an ink button naming the screen and the Esc that
// leaves focus; it has the strong edge; it is there in full screen too; a click on it goes back to the whole canvas.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { Home } from "./Home.js";

const APP = "http://localhost:5173";

const api = (doc: WorkspaceDoc): InspaApi => ({
  getConfig: vi.fn(async () => ({ appUrl: APP })),
  edit: vi.fn(),
  getWorkspace: vi.fn(async () => ({ workspace: doc })),
  saveWorkspace: vi.fn(async (d) => d),
});

beforeEach(() => {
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
  await waitFor(() => {
    if (!scr.querySelector("iframe")) throw new Error("no frame yet");
  });
  fireEvent.doubleClick(scr);
  await screen.findByTitle("Your app");
  await act(async () => {});
  await act(async () => {});
}

describe("the dock's focus chip", () => {
  it("names the focused screen first in the dock, with Esc; the dock has the focus edge", async () => {
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [{ id: "s1", route: "/invoices", label: "Invoices overview", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] };
    render(<Home api={api(doc)} search="" />);
    await focusScreen();
    const chip = await screen.findByTestId("dock-focus");
    expect(chip.textContent).toContain("Invoices overview");
    expect(chip.textContent).toContain("Esc");
    expect(chip.closest(".ip-dockbar")?.firstElementChild).toBe(chip);
    expect(screen.getByTestId("dock").classList.contains("ip-dock--focus")).toBe(true);
    expect(chip.textContent).toContain("Invoices overview, leave focus");
    expect(chip.title).toBe("Invoices overview: back to the whole canvas (Esc)");
  });

  it("falls back to the route, stays in full screen, and a click leaves focus", async () => {
    const doc: WorkspaceDoc = { schemaVersion: 2, screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] };
    render(<Home api={api(doc)} search="" />);
    await focusScreen();
    expect((await screen.findByTestId("dock-focus")).textContent).toContain("/invoices");
    fireEvent.click(await screen.findByTestId("full-screen"));
    await waitFor(() => expect(screen.getByTestId("canvas-under-editor").hasAttribute("data-full")).toBe(true));
    expect(screen.getByTestId("dock-focus")).toBeTruthy();
    fireEvent.click(screen.getByTestId("dock-focus"));
    await waitFor(() => expect(screen.queryByTestId("focus-editor")).toBeNull());
    expect(screen.queryByTestId("dock-focus")).toBeNull();
  });
});
