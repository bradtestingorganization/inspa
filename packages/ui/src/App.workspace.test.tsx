import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi, SetupInfo } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { statusOf } from "./Workspace.js";
import { openPanel, panelTab } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

async function renderApp(extra: Partial<InspaApi> = {}) {
  const api: InspaApi = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true })),
    ...extra,
  };
  render(<App api={api} search="" />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  await act(async () => {});
  return { api, frame };
}

const press = (key: string, target: Element | Window = window) => fireEvent.keyDown(target, { key });

describe("workspace shell (#209)", () => {
  it("has a top bar, a left sidebar, the canvas and a right panel with tabs", async () => {
    await renderApp();
    expect(screen.getByTestId("session-name").textContent).toBe("Untitled session");
    expect(screen.getByRole("button", { name: "Send to dev" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Redo" })).toHaveProperty("disabled", true);
    const left = screen.getByRole("tablist", { name: "Sidebar" });
    expect(
      within(left)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["Layers", "System"]);
    const right = screen.getByRole("tablist", { name: "Panel" });
    expect(
      within(right)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["Design", "Changes", "Review"]);
    expect(panelTab("Inspector").getAttribute("aria-selected")).toBe("true"); // opens on Design (Ink v8)
    expect(screen.getByLabelText("Describe the change")).toBeTruthy();
    expect(screen.getByTestId("canvas-toolbar")).toBeTruthy();
  });

  it("switching right-panel tabs shows the inspector or the history placeholder", async () => {
    await renderApp();
    openPanel("Inspector");
    expect(screen.getByRole("complementary", { name: "Inspector" })).toBeTruthy();
    // The composer is docked under both tabs (ui-revamp §10.3).
    expect(screen.getByLabelText("Describe the change")).toBeTruthy();
    openPanel("History");
    expect(screen.getByRole("tabpanel", { name: "Changes" }).textContent).toContain("Every edit in this session");
    expect(screen.getByLabelText("Describe the change")).toBeTruthy();
  });

  it("viewport presets size the frame and zoom scales it", async () => {
    const { frame } = await renderApp();
    expect(frame.style.width).toBe("100%");
    fireEvent.click(screen.getByRole("button", { name: "Tablet" }));
    expect(frame.style.width).toBe("768px");
    expect(screen.getByRole("button", { name: "Tablet" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Phone" }));
    expect(frame.style.width).toBe("390px");
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(screen.getByTestId("zoom-value").textContent).toBe("75%");
    expect(screen.getByTestId("zoom-value").getAttribute("aria-label")).toBe("75%, reset zoom"); // label in name (#1004)
    expect(frame.style.transform).toBe("scale(0.75)");
    fireEvent.click(screen.getByRole("button", { name: /reset zoom/i }));
    expect(frame.style.transform).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Desktop" }));
    expect(frame.style.width).toBe("1280px");
    // Same iframe element: resizing never reloads the app (the overlay connection survives).
    expect(screen.getByTitle("Your app")).toBe(frame);
    // Resolution presets in the same menu: a device's width, either way round.
    // The Viewport menu stays open when its size dropdown opens (a nested menu's trigger is not a choice).
    fireEvent.click(screen.getByTestId("viewport-menu"));
    fireEvent.click(screen.getByRole("button", { name: /^Device preset/ }));
    expect(screen.getByTestId("viewport-menu").getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(within(screen.getByRole("group", { name: "Device preset presets" })).getByRole("button", { name: /^iPhone 15 393/ }));
    expect(frame.style.width).toBe("393px");
    fireEvent.click(screen.getByRole("button", { name: "Rotate to landscape" }));
    expect(frame.style.width).toBe("852px");
    expect(screen.getByTitle("Your app")).toBe(frame);
  });

  it("V toggles select mode; [ and ] collapse the panels; not while typing", async () => {
    const { frame } = await renderApp();
    const spy = vi.spyOn(frame.contentWindow!, "postMessage");
    const select = screen.getByRole("button", { name: "Select" });
    press("v");
    expect(select.getAttribute("aria-pressed")).toBe("false");
    expect(spy).toHaveBeenCalledWith({ type: "inspa:mode", version: PROTOCOL_VERSION, on: false }, APP);
    press("V");
    expect(select.getAttribute("aria-pressed")).toBe("true");

    press("[");
    expect(screen.queryByRole("tablist", { name: "Sidebar" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
    expect(screen.getByRole("tablist", { name: "Sidebar" })).toBeTruthy();
    press("]");
    expect(screen.queryByRole("tablist", { name: "Panel" })).toBeNull();
    press("]");
    expect(screen.getByRole("tablist", { name: "Panel" })).toBeTruthy();

    // Typing a prompt: keys stay in the field.
    const input = screen.getByLabelText("Describe the change");
    press("v", input);
    press("[", input);
    expect(select.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("tablist", { name: "Sidebar" })).toBeTruthy();
  });

  it("the panel edges resize with the keyboard, within limits", async () => {
    await renderApp();
    const edge = screen.getByRole("separator", { name: "Resize sidebar" });
    const panel = screen.getByTestId("left-panel");
    expect(panel.style.width).toBe("248px");
    fireEvent.keyDown(edge, { key: "ArrowRight" });
    expect(panel.style.width).toBe("264px");
    for (let i = 0; i < 40; i++) fireEvent.keyDown(edge, { key: "ArrowLeft" });
    expect(panel.style.width).toBe("200px");
  });
});

describe("agent status dot", () => {
  const base: SetupInfo = {
    agent: "claude",
    signIn: { signedIn: true, message: "" },
    browser: { state: "ready", browser: "chromium" },
  };
  it("summarises the setup", () => {
    expect(statusOf(null).state).toBe("unknown");
    expect(statusOf(base)).toEqual({ state: "ok", text: "claude ready" });
    // Signed out is not a startup state (#1453): it is asked at the first prompt.
    expect(statusOf({ ...base, signIn: { signedIn: false, message: "Not signed in" } }).state).toBe("ok");
    expect(statusOf({ ...base, browser: { state: "downloading", message: "…" } }).state).toBe("busy");
  });

  it("is in the top bar", async () => {
    await renderApp({ getSetup: async () => base });
    await act(async () => {});
    expect(screen.getByTestId("agent-status").getAttribute("aria-label")).toBe("claude ready");
  });
});
