import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { BREAKPOINTS_KEY } from "./viewport.js";
import { openPanel } from "./test/panels.js";

const APP = "http://localhost:5173";

beforeEach(() => window.localStorage.removeItem(BREAKPOINTS_KEY));
afterEach(cleanup);

async function renderApp() {
  const api: InspaApi = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true })),
  };
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return api;
}

const frames = () => screen.getAllByTitle(/^Your app at /) as HTMLIFrameElement[];

/** A message from one frame's overlay. */
async function from(frame: HTMLIFrameElement, data: Record<string, unknown>) {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { version: PROTOCOL_VERSION, ...data }, origin: APP, source: frame.contentWindow }),
    );
  });
}

const selectMsg = (src: string, extra: Record<string, unknown> = {}) => ({
  type: "inspa:select",
  src,
  component: "Button",
  tag: "button",
  text: "Export",
  source: { file: "src/billing/InvoicesPage.tsx", line: 32, column: 9 },
  ...extra,
});

describe("Breakpoints mode (#263)", () => {
  it("the toolbar toggle shows phone / tablet / desktop frames of the same app; off restores the single frame", async () => {
    await renderApp();
    const toggle = screen.getByRole("button", { name: "Breakpoints" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const fs = frames();
    expect(fs.map((f) => f.title)).toEqual(["Your app at Phone 390px", "Your app at Tablet 834px", "Your app at Desktop 1440px"]);
    expect(fs.map((f) => f.style.width)).toEqual(["390px", "834px", "1440px"]);
    expect(fs.every((f) => f.getAttribute("src") === fs[0]!.getAttribute("src"))).toBe(true);
    expect(screen.queryByTitle("Your app")).toBeNull();
    // The single-viewport presets rest while breakpoints are on.
    expect(screen.getByRole("button", { name: "Tablet" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Zoom in" })).toHaveProperty("disabled", true);

    fireEvent.click(toggle);
    expect(screen.getByTitle("Your app")).toBeTruthy();
    expect(screen.queryAllByTitle(/^Your app at /)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Tablet" })).toHaveProperty("disabled", false);
  });

  it("widths are editable, clamped, and remembered for this viewer", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Breakpoints" }));
    const phone = screen.getByLabelText("Phone width") as HTMLInputElement;
    fireEvent.change(phone, { target: { value: "375" } });
    fireEvent.keyDown(phone, { key: "Enter" });
    expect(frames()[0]!.style.width).toBe("375px");
    expect(window.localStorage.getItem(BREAKPOINTS_KEY)).toBe("[375,834,1440]");
    const tablet = screen.getByLabelText("Tablet width") as HTMLInputElement;
    fireEvent.change(tablet, { target: { value: "10" } });
    fireEvent.blur(tablet);
    expect(frames()[1]!.style.width).toBe("240px");
    // Garbage is put back.
    fireEvent.change(tablet, { target: { value: "" } });
    fireEvent.blur(tablet);
    expect(tablet.value).toBe("240");

    cleanup();
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Breakpoints" }));
    expect(frames().map((f) => f.style.width)).toEqual(["375px", "240px", "1440px"]);
  });

  it("selecting in one frame selects it in every other frame and drives the panels", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Breakpoints" }));
    const [phone, tablet, desktop] = frames() as [HTMLIFrameElement, HTMLIFrameElement, HTMLIFrameElement];
    const spies = [phone, tablet, desktop].map((f) => vi.spyOn(f.contentWindow!, "postMessage"));

    // Clicked in the tablet frame: it becomes the active frame.
    await from(tablet, selectMsg("src/ui/Button.tsx:5:3", { usage: "src/billing/InvoicesPage.tsx:32:9" }));
    expect(screen.getByTestId("selection-chip").textContent).toContain("Button");
    const selectSrc = { type: "inspa:select-src", version: PROTOCOL_VERSION, src: "src/billing/InvoicesPage.tsx:32:9" };
    expect(spies[0]).toHaveBeenCalledWith(selectSrc, APP);
    expect(spies[2]).toHaveBeenCalledWith(selectSrc, APP);
    expect(spies[1]).not.toHaveBeenCalledWith(selectSrc, APP);
    expect(tablet.parentElement!.hasAttribute("data-active")).toBe(true);

    // The other frames' echoes don't steal the active frame or re-mirror.
    spies.forEach((s) => s.mockClear());
    await from(phone, selectMsg("src/ui/Button.tsx:5:3", { usage: "src/billing/InvoicesPage.tsx:32:9" }));
    await from(desktop, selectMsg("src/ui/Button.tsx:5:3", { usage: "src/billing/InvoicesPage.tsx:32:9" }));
    expect(tablet.parentElement!.hasAttribute("data-active")).toBe(true);
    spies.forEach((s) => expect(s).not.toHaveBeenCalledWith(expect.objectContaining({ type: "inspa:select-src" }), APP));

    // Only the active frame's computed style reaches the Inspector.
    await from(phone, { type: "inspa:computed-style", src: "src/ui/Button.tsx:5:3", style: { "padding-top": "99px" } });
    await from(tablet, { type: "inspa:computed-style", src: "src/ui/Button.tsx:5:3", style: { "padding-top": "7px" } });
    openPanel("Inspector");
    const inspector = screen.getByRole("complementary", { name: "Inspector" });
    expect(inspector.textContent).toContain("Button");

    // A later click in the desktop frame moves the active frame there.
    await from(desktop, selectMsg("src/billing/InvoicesPage.tsx:40:7", { component: "h1", tag: "h1", usage: undefined }));
    expect(desktop.parentElement!.hasAttribute("data-active")).toBe(true);
    expect(spies[0]).toHaveBeenCalledWith(
      { type: "inspa:select-src", version: PROTOCOL_VERSION, src: "src/billing/InvoicesPage.tsx:40:7" },
      APP,
    );

    // Clearing reaches every frame; mode changes too.
    spies.forEach((s) => s.mockClear());
    openPanel("Prompt");
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    for (const s of spies) expect(s).toHaveBeenCalledWith({ type: "inspa:clear", version: PROTOCOL_VERSION }, APP);
    fireEvent.click(screen.getByRole("button", { name: "Interact" })); // Select is already on: a no-op since #523
    for (const s of spies) expect(s).toHaveBeenCalledWith(expect.objectContaining({ type: "inspa:mode" }), APP);
  });

  it("a frame's own deselect clears the selection everywhere", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Breakpoints" }));
    const [phone, tablet] = frames() as [HTMLIFrameElement, HTMLIFrameElement];
    await from(phone, selectMsg("src/billing/InvoicesPage.tsx:40:7"));
    const spy = vi.spyOn(tablet.contentWindow!, "postMessage");
    await from(phone, { type: "inspa:deselect" });
    expect(screen.getByTestId("selection-chip").textContent).toContain("Click an element");
    expect(spy).toHaveBeenCalledWith({ type: "inspa:clear", version: PROTOCOL_VERSION }, APP);
  });
});
