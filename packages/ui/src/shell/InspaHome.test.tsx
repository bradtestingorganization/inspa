// The Inspa logo goes home: a click asks the server for the launcher (POST /api/launcher) and opens it in this tab.
// In the editor the mark keeps the agent's status, and the status menu is on the chevron beside it.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InspaHome } from "./InspaHome.js";
import { TopBar, type TopBarProps } from "./TopBar.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

describe("InspaHome", () => {
  it("asks the server for the launcher with a JSON POST and goes there", async () => {
    const fetchImpl = answer(200, { url: "http://127.0.0.1:51234/" });
    const go = vi.fn();
    render(<InspaHome go={go} fetchImpl={fetchImpl} />);
    const button = screen.getByRole("button", { name: "Inspa home: your projects" });
    expect(screen.getByRole("img", { name: "Inspa" })).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(go).toHaveBeenCalledWith("http://127.0.0.1:51234/"));
    expect(fetchImpl).toHaveBeenCalledWith("/api/launcher", expect.objectContaining({ method: "POST", headers: { "content-type": "application/json" } }));
  });

  it("says why when the launcher does not open, and stays here", async () => {
    const go = vi.fn();
    render(<InspaHome go={go} fetchImpl={answer(502, { error: "Could not open the Inspa launcher: boom" })} />);
    fireEvent.click(screen.getByTestId("inspa-home"));
    expect((await screen.findByTestId("inspa-home-error")).textContent).toBe("Could not open the Inspa launcher: boom");
    expect(go).not.toHaveBeenCalled();
  });
});

const props = (): TopBarProps => ({
  sessionName: "Tidy invoices",
  appUrl: "http://localhost:5173",
  componentView: false,
  route: "/",
  canBack: false,
  canForward: false,
  onBack: () => {},
  onForward: () => {},
  onPages: () => {},
  setup: null,
  history: { session: true, canUndo: false, canRedo: false, undoing: false, busy: true, onUndo: () => {}, onRedo: () => {} },
  boardReady: false,
  canHandoffSession: false,
  onHandOff: () => {},
});

describe("the editor's top bar", () => {
  it("the logo goes to the launcher and keeps the status; the chevron opens the status menu", async () => {
    const fetchImpl = answer(200, { url: "http://127.0.0.1:51234/" });
    vi.stubGlobal("fetch", fetchImpl);
    const assign = vi.fn();
    const location = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...location, assign } });
    try {
      render(<TopBar {...props()} />);
      const home = screen.getByTestId("inspa-home");
      expect(home.querySelector(".ip-live")?.getAttribute("data-state")).toBe("busy");
      expect(home.title).toMatch(/working · Inspa home: your projects$/);
      const menu = screen.getByTestId("live-mark");
      expect(menu.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(menu);
      expect(menu.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByTestId("live-mark-pop")).toBeTruthy();
      fireEvent.click(home);
      await waitFor(() => expect(assign).toHaveBeenCalledWith("http://127.0.0.1:51234/"));
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: location });
    }
  });
});
