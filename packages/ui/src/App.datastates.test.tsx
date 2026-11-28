// Data states (#291): the Inspector's Data row reloads the canvas with the declared query value.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { dataStateLabel } from "./Inspector.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const DECL = { query: "state", values: ["empty", "error"] };

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

function mockApi(): InspaApi {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: [], tokens: [] })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
  };
}

async function setup(dataStates?: unknown) {
  render(<App api={mockApi()} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  openPanel("Inspector");
  post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: `${APP}/invoices`, ...(dataStates ? { dataStates } : {}) });
  const panel = screen.getByRole("complementary", { name: "Inspector" });
  return { frame, spy, panel };
}

describe("data states (#291)", () => {
  it("no declaration: no Data section", async () => {
    const { panel } = await setup();
    expect(within(panel).queryByRole("group", { name: "Data" })).toBeNull();
  });

  it("Empty reloads the canvas on the current route with ?state=empty; Live takes it off", async () => {
    const { frame, panel } = await setup(DECL);
    const data = within(panel).getByRole("group", { name: "Data" });
    expect(within(data).getAllByRole("button").map((b) => b.textContent)).toEqual(["Live", "Empty", "Error"]);
    expect(within(data).getByRole("button", { name: "Live" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("data-state-chip")).toBeNull();

    fireEvent.click(within(data).getByRole("button", { name: "Empty" }));
    expect(frame.getAttribute("src")).toBe(`${APP}/invoices?state=empty`);
    expect(within(data).getByRole("button", { name: "Empty" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("data-state-chip").textContent).toContain("Data: Empty");

    post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: `${APP}/invoices?state=empty`, dataStates: DECL });
    fireEvent.click(within(data).getByRole("button", { name: "Live" }));
    expect(frame.getAttribute("src")).toBe(`${APP}/invoices`);
    expect(screen.queryByTestId("data-state-chip")).toBeNull();
  });

  it("the chip's × goes back to live data", async () => {
    const { frame, panel } = await setup(DECL);
    fireEvent.click(within(panel).getByRole("button", { name: "Error" }));
    expect(frame.getAttribute("src")).toBe(`${APP}/invoices?state=error`);
    fireEvent.click(screen.getByRole("button", { name: "Back to live data" }));
    expect(frame.getAttribute("src")).toBe(`${APP}/invoices`);
  });

  it("a route change that drops the parameter gets it back (replacing the history entry)", async () => {
    const { frame, panel } = await setup(DECL);
    fireEvent.click(within(panel).getByRole("button", { name: "Empty" }));
    // The reloaded frame is a new window.
    const spy = vi.spyOn(frame.contentWindow!, "postMessage");
    post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: `${APP}/invoices?state=empty`, dataStates: DECL });
    post({ type: "inspa:route", version: PROTOCOL_VERSION, url: `${APP}/customers` });
    expect(spy).toHaveBeenCalledWith(
      { type: "inspa:route-go", version: PROTOCOL_VERSION, path: "/customers?state=empty", replace: true },
      APP,
    );
    // Already in the state: nothing to fix.
    spy.mockClear();
    post({ type: "inspa:route", version: PROTOCOL_VERSION, url: `${APP}/customers?state=empty` });
    expect(spy).not.toHaveBeenCalledWith(expect.objectContaining({ type: "inspa:route-go" }), APP);
  });

  it("opening the app on a state's URL shows that state as chosen", async () => {
    render(<App api={mockApi()} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    openPanel("Inspector");
    post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: `${APP}/invoices?state=error`, dataStates: DECL });
    const data = within(screen.getByRole("complementary", { name: "Inspector" })).getByRole("group", { name: "Data" });
    expect(within(data).getByRole("button", { name: "Error" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("labels values for people", () => {
    expect(dataStateLabel("empty")).toBe("Empty");
    expect(dataStateLabel("not-found")).toBe("Not found");
  });
});
