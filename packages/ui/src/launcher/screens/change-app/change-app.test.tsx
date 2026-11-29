// "Change app" on the launcher's home (#1608): one small line per monorepo whose chosen app is a recent project;
// pressing it opens the workspace's folder (which shows the list again); nothing is drawn without such a workspace.
import { act, cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LauncherApi } from "../../api.js";
import { Launcher } from "../../Launcher.js";
import type { LauncherStep } from "../../steps/index.js";
import { screens } from "../index.js";
import { screen } from "./index.js";

afterEach(cleanup);

const SHOP = { workspace: "/work/shop", name: "shop", app: { name: "@acme/web", path: "apps/web", dir: "/work/shop/apps/web" } };

function fakeApi(workspaces: unknown): LauncherApi {
  return {
    get: vi.fn(async () => ({ workspaces }) as never),
    post: vi.fn(async () => ({}) as never),
    open: vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4600/" })),
  };
}

/** A step that is always shown and says which folder it was given. */
const shows: LauncherStep = { id: "shows", title: "Shown", Component: ({ path }) => <p data-testid="shown">{path}</p> };

describe("Change app (#1608)", () => {
  it("is found in the folder, after the recent projects", () => {
    const ids = screens.map((s) => s.id);
    expect(ids).toContain("change-app");
    expect(ids.indexOf("change-app")).toBeGreaterThan(ids.indexOf("recents"));
  });

  it("says which app the workspace opens, and Change app opens the workspace's folder", async () => {
    const api = fakeApi([SHOP]);
    render(<Launcher screens={[screen]} steps={[shows]} api={api} navigate={vi.fn()} pickFolder={null} />);
    const button = await page.findByRole("button", { name: "Change app for shop" });
    expect(button.textContent).toBe("Change app");
    expect(page.getByTestId("launcher-change-app").textContent).toContain("shop holds several apps. It opens @acme/web.");
    expect(api.get).toHaveBeenCalledWith("/api/launcher/apps");
    fireEvent.click(button);
    expect((await page.findByTestId("shown")).textContent).toBe("/work/shop");
  });

  it("draws nothing without a workspace, for an answer it does not understand, or when the list cannot be read", async () => {
    for (const answer of [[], "nonsense", [{ workspace: 3 }]]) {
      const api = fakeApi(answer);
      render(<Launcher screens={[screen]} steps={[]} api={api} navigate={vi.fn()} pickFolder={null} />);
      await waitFor(() => expect(api.get).toHaveBeenCalled());
      expect(page.queryByTestId("launcher-change-app")).toBeNull();
      cleanup();
    }
    const api = fakeApi([]);
    api.get = vi.fn(async () => {
      throw new Error("down");
    });
    render(<Launcher screens={[screen]} steps={[]} api={api} navigate={vi.fn()} pickFolder={null} />);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(page.queryByRole("button", { name: /Change app/ })).toBeNull();
  });

  it("looks again after something is pressed on the home, so a project removed from the recents takes its line with it", async () => {
    const api = fakeApi([SHOP]);
    // The line listens for presses in a passive effect that runs after the line is drawn. findByRole can see the
    // line before React has run that effect (on a loaded runner, after waitFor's own setTimeout), and a click in
    // that gap is missed. Rendering inside act waits for the list and flushes every effect of drawing it.
    await act(async () => {
      render(<Launcher screens={[screen]} steps={[]} api={api} navigate={vi.fn()} pickFolder={null} />);
    });
    expect(page.getByRole("button", { name: "Change app for shop" })).toBeTruthy();
    api.get = vi.fn(async () => ({ workspaces: [] }) as never);
    fireEvent.click(document.body);
    await waitFor(() => expect(page.queryByRole("button", { name: /Change app/ })).toBeNull(), { timeout: 2000 });
  });

  it("looks again after a press that lands in the same task as the line first being drawn (#684)", async () => {
    let answer: (value: unknown) => void = () => {};
    const api = fakeApi([SHOP]);
    api.get = vi.fn(() => new Promise((resolve) => (answer = resolve)) as never);
    render(<Launcher screens={[screen]} steps={[]} api={api} navigate={vi.fn()} pickFolder={null} />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    // The press is dispatched from a MutationObserver: a microtask right after React commits the line, before
    // React runs that commit's passive effects in a later task. A listener attached by such an effect misses it.
    let pressedWhenDrawn = false;
    const observer = new MutationObserver(() => {
      if (pressedWhenDrawn || !document.querySelector('[data-testid="launcher-change-app"]')) return;
      pressedWhenDrawn = true;
      api.get = vi.fn(async () => ({ workspaces: [] }) as never);
      document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      answer({ workspaces: [SHOP] });
      await waitFor(() => expect(pressedWhenDrawn).toBe(true));
      await waitFor(() => expect(page.queryByRole("button", { name: /Change app/ })).toBeNull(), { timeout: 2000 });
    } finally {
      observer.disconnect();
    }
  });
});
