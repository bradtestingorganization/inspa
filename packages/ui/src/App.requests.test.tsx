// Forced request states (#307): the Requests toggles in the Inspector's States row tell the
// overlay to hold or fail the page's requests; the canvas bar shows what's forced.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { forcedStateOf } from "./History.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { requestBadge, requestStatusOf } from "./RequestStates.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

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

async function setup() {
  render(<App api={mockApi()} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  openPanel("Inspector");
  post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: `${APP}/invoices` });
  const panel = screen.getByRole("complementary", { name: "Inspector" });
  const row = within(panel).getByRole("group", { name: "Requests" });
  return { frame, spy, row };
}

const holdSent = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls
    .map((c) => c[0] as { type?: string; hold?: unknown })
    .filter((m) => m.type === "inspa:request-hold")
    .map((m) => m.hold);

describe("forced request states (#307)", () => {
  it("Loading tells the overlay to hold requests; the bar shows the count; Release stops it", async () => {
    const { spy, row } = await setup();
    const loading = within(row).getByRole("button", { name: "Loading" });
    expect(loading.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("request-state-bar")).toBeNull();

    fireEvent.click(loading);
    expect(holdSent(spy)).toEqual([{ mode: "loading" }]);
    expect(loading.getAttribute("aria-pressed")).toBe("true");
    post({ type: "inspa:requests", version: PROTOCOL_VERSION, hold: { mode: "loading" }, held: 3, seen: ["/api/invoices"] });
    expect(screen.getByTestId("request-state-bar").textContent).toContain("Forced: Loading (3 requests held)");

    fireEvent.click(within(screen.getByTestId("request-state-bar")).getByRole("button", { name: "Release" }));
    expect(holdSent(spy).at(-1)).toBeNull();
    expect(screen.queryByTestId("request-state-bar")).toBeNull();
  });

  it("Request error sends a 500 hold, or a network error with that option, narrowed by the filter", async () => {
    const { spy, row } = await setup();
    post({ type: "inspa:requests", version: PROTOCOL_VERSION, hold: null, held: 0, seen: ["/api/invoices", "/api/me"] });
    const input = within(row).getByRole("combobox", { name: "Requests to match" });
    const options = [...(document.getElementById(input.getAttribute("list")!)?.querySelectorAll("option") ?? [])].map((o) => o.getAttribute("value"));
    expect(options).toEqual(["/api/invoices", "/api/me"]);
    fireEvent.change(input, { target: { value: "/api/invoices" } });
    fireEvent.blur(input);
    fireEvent.click(within(row).getByRole("button", { name: "Request error" }));
    expect(holdSent(spy)).toEqual([{ mode: "error", match: "/api/invoices" }]);
    fireEvent.click(within(row).getByTestId("request-error-kind"));
    fireEvent.click(within(row).getByRole("button", { name: "Network error" }));
    expect(holdSent(spy).at(-1)).toEqual({ mode: "network", match: "/api/invoices" });
    post({ type: "inspa:requests", version: PROTOCOL_VERSION, hold: { mode: "network", match: "/api/invoices" }, held: 0, seen: [] });
    expect(screen.getByTestId("request-state-bar").textContent).toContain("Forced: Request error (network) · /api/invoices");
    fireEvent.click(within(row).getByRole("button", { name: "Request error" }));
    expect(holdSent(spy).at(-1)).toBeNull();
  });

  it("a frame that reloads with a forced state shows it as on", async () => {
    const { row } = await setup();
    post({ type: "inspa:requests", version: PROTOCOL_VERSION, hold: { mode: "error" }, held: 0, seen: [] });
    expect(within(row).getByRole("button", { name: "Request error" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("request-state-bar").textContent).toContain("Forced: Request error (500)");
  });

  it("labels and History chips", () => {
    expect(requestBadge(requestStatusOf({ hold: { mode: "loading" }, held: 1, seen: [] }))).toBe("Forced: Loading (1 request held)");
    expect(requestBadge(requestStatusOf({ hold: null, held: 0, seen: [] }))).toBeNull();
    expect(requestStatusOf({ hold: { mode: "nope" } as never, held: -2, seen: [1 as never, "/a"] })).toEqual({ hold: null, held: 0, seen: ["/a"] });
    expect(forcedStateOf("/invoices?__inspa_requests=loading")).toBe("Loading state");
    expect(forcedStateOf("/invoices?__inspa_requests=network")).toBe("Request error state");
    expect(forcedStateOf("/invoices")).toBeNull();
  });
});
