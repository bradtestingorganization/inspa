/** Compare with main (#303): the toolbar / palette toggle, side by side and overlay, route + viewport + scroll follow. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type CompareMainInfo, type InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const MAIN = "http://localhost:6111/";

function fromApp(data: Record<string, unknown>, source?: Window | null) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data }, ...(source ? { source } : {}) }),
    );
  });
}

async function setup(compareMain: InspaApi["compareMain"]) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
    getRoutes: vi.fn(async () => ({ router: "none" as const, routes: [] })),
    ...(compareMain ? { compareMain } : {}),
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  const posted: Array<Record<string, unknown>> = [];
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((m: unknown) => void posted.push(m as Record<string, unknown>));
  await act(async () => {});
  fromApp({ type: "inspa:ready", url: `${APP}/invoices` }, frame.contentWindow);
  return { api, frame, posted };
}

const ready = (): CompareMainInfo => ({ state: "ready", url: MAIN, ref: "main", commit: "abcdef1234567" });

describe("Compare with main (#303)", () => {
  it("toolbar toggle starts main, shows it side by side on the same route, then overlay with opacity + difference", async () => {
    const compareMain = vi.fn(async (on: boolean) => (on ? ready() : { state: "off" as const }));
    const { frame, posted } = await setup(compareMain);
    const toggle = screen.getByTestId("compare-main-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await act(async () => fireEvent.click(toggle));
    expect(compareMain).toHaveBeenCalledWith(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    // Side by side: session frame (unchanged, not reloaded) and main's frame on the same route.
    expect(screen.getByTitle("Your app")).toBe(frame);
    const main = screen.getByTestId("compare-main-frame") as HTMLIFrameElement;
    expect(main.src).toBe(`${MAIN.replace(/\/$/, "")}/invoices`);
    expect(screen.getByTestId("compare-legend").textContent).toContain("main @ abcdef1");
    expect(screen.getByTestId("compare-main-box").style.width).toBe("calc(50% - 8px)");
    // The session's overlay is asked for scroll reports.
    expect(posted).toContainEqual({ type: "inspa:watch-view", version: PROTOCOL_VERSION, on: true });

    // The route follows the session (Pages tab / back / forward move the session frame; it reports).
    fromApp({ type: "inspa:route", url: `${APP}/settings` }, frame.contentWindow);
    expect((screen.getByTestId("compare-main-frame") as HTMLIFrameElement).src).toBe(`${MAIN.replace(/\/$/, "")}/settings`);

    // Scroll follows the session: main gets an inspa:goto.
    const mainPosts: unknown[] = [];
    vi.spyOn((screen.getByTestId("compare-main-frame") as HTMLIFrameElement).contentWindow!, "postMessage").mockImplementation(
      (m: unknown) => void mainPosts.push(m),
    );
    fromApp({ type: "inspa:view", url: `${APP}/settings`, scrollX: 0, scrollY: 420 }, frame.contentWindow);
    expect(mainPosts).toContainEqual({ type: "inspa:goto", version: PROTOCOL_VERSION, scrollX: 0, scrollY: 420 });

    // Viewport presets apply to both frames.
    fireEvent.click(screen.getByRole("button", { name: "Phone" }));
    const mainBox = screen.getByTestId("compare-main-box");
    expect(mainBox.getAttribute("data-viewport")).toBe("phone");
    expect(screen.getAllByTestId("frame-box")[0]!.getAttribute("data-viewport")).toBe("phone");
    expect((screen.getByTestId("compare-main-frame") as HTMLIFrameElement).style.width).toBe(frame.style.width);

    // Overlay: main sits over the session in the same box, at 50% by default, and doesn't take clicks.
    fireEvent.click(screen.getByRole("button", { name: "Overlay" }));
    expect(screen.queryByTestId("compare-main-box")).toBeNull();
    const over = screen.getByTestId("compare-main-frame") as HTMLIFrameElement;
    expect(over.parentElement).toBe(frame.parentElement);
    expect(over.style.opacity).toBe("0.5");
    expect(over.style.pointerEvents).toBe("none");
    fireEvent.change(screen.getByLabelText("Main opacity"), { target: { value: "80" } });
    expect(over.style.opacity).toBe("0.8");
    fireEvent.click(screen.getByRole("button", { name: "Difference" }));
    expect(over.style.mixBlendMode).toBe("difference");
    expect(screen.getByTitle("Your app")).toBe(frame); // the session canvas never reloaded

    // Off: main's frame goes, the server is told to clean up, and the session stops reporting scroll.
    await act(async () => fireEvent.click(toggle));
    expect(compareMain).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId("compare-main-frame")).toBeNull();
    expect(screen.queryByTestId("compare-bar")).toBeNull();
    expect(posted).toContainEqual({ type: "inspa:watch-view", version: PROTOCOL_VERSION, on: false });
  });

  it("a failed start shows the reason inline; the session canvas keeps working; Try again retries", async () => {
    let fail = true;
    const compareMain = vi.fn(async (on: boolean) => {
      if (on && fail) throw new ApiError("The dev server for main didn't start: `npm run dev` exited (code 1)", 502);
      return on ? ready() : { state: "off" as const };
    });
    const { frame } = await setup(compareMain);
    await act(async () => fireEvent.click(screen.getByTestId("compare-main-toggle")));
    const err = screen.getByTestId("compare-error");
    expect(err.textContent).toContain("Couldn't start main: The dev server for main didn't start: `npm run dev` exited (code 1)");
    expect(screen.queryByTestId("compare-main-frame")).toBeNull();
    expect(screen.getByTitle("Your app")).toBe(frame);
    expect((screen.getByRole("button", { name: "Phone" }) as HTMLButtonElement).disabled).toBe(false);

    fail = false;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(screen.getByTestId("compare-main-frame")).toBeTruthy();
  });

  it("is in the ⌘K palette, and can't be turned on while Breakpoints is on", async () => {
    const compareMain = vi.fn(async (on: boolean) => (on ? ready() : { state: "off" as const }));
    await setup(compareMain);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByRole("combobox", { name: "Ask, find or run a command" });
    fireEvent.change(input, { target: { value: "compare with main" } });
    const option = screen.getByRole("option", { name: /Compare with main/ });
    await act(async () => fireEvent.click(option));
    expect(compareMain).toHaveBeenCalledWith(true);
    expect(screen.getByTestId("compare-main-frame")).toBeTruthy();

    // Breakpoints takes the canvas: comparing stops, and the toggle explains why it's off.
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Breakpoints" })));
    expect(compareMain).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId("compare-main-frame")).toBeNull();
    const toggle = screen.getByTestId("compare-main-toggle") as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.title).toBe("Turn Breakpoints off to compare with main");
  });

  it("no toggle without the CLI's compare API", async () => {
    await setup(undefined);
    expect(screen.queryByTestId("compare-main-toggle")).toBeNull();
  });
});
