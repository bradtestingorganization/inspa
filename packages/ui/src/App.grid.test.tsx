import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { BREAKPOINTS_KEY, GRID_KEY } from "./viewport.js";

const APP = "http://localhost:5173";

beforeEach(() => {
  window.sessionStorage.removeItem(GRID_KEY);
  window.localStorage.removeItem(BREAKPOINTS_KEY);
});
afterEach(cleanup);

async function renderApp() {
  const api: InspaApi = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true })),
  };
  const view = render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return view;
}

async function ready(frame: HTMLIFrameElement) {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "inspa:ready", version: PROTOCOL_VERSION, url: `${APP}/` },
        origin: APP,
        source: frame.contentWindow,
      }),
    );
  });
}

const gridMsg = (on: boolean) => ({ type: "inspa:grid", version: PROTOCOL_VERSION, on });

describe("layout grid overlay toggle (#280)", () => {
  it("the canvas toolbar's Grid toggle tells the overlay and is remembered for the session", async () => {
    const view = await renderApp();
    const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
    const spy = vi.spyOn(frame.contentWindow!, "postMessage");
    const toggle = screen.getByTestId("grid-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(spy).toHaveBeenCalledWith(gridMsg(true), APP);
    expect(window.sessionStorage.getItem(GRID_KEY)).toBe("1");

    // A fresh load of the UI in the same session starts with the grid on, and a (re)loaded frame gets it.
    view.unmount();
    await renderApp();
    expect(screen.getByTestId("grid-toggle").getAttribute("aria-pressed")).toBe("true");
    const again = screen.getByTitle("Your app") as HTMLIFrameElement;
    const spy2 = vi.spyOn(again.contentWindow!, "postMessage");
    await ready(again);
    expect(spy2).toHaveBeenCalledWith(gridMsg(true), APP);

    fireEvent.click(screen.getByTestId("grid-toggle"));
    expect(spy2).toHaveBeenCalledWith(gridMsg(false), APP);
    expect(window.sessionStorage.getItem(GRID_KEY)).toBe("0");
  });

  it("in Breakpoints mode the grid goes to every frame", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Breakpoints" }));
    const frames = screen.getAllByTitle(/^Your app at /) as HTMLIFrameElement[];
    const spies = frames.map((f) => vi.spyOn(f.contentWindow!, "postMessage"));
    fireEvent.click(screen.getByTestId("grid-toggle"));
    for (const s of spies) expect(s).toHaveBeenCalledWith(gridMsg(true), APP);
  });
});
