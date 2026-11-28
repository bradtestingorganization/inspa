import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InvoicesRoute } from "./billing/InvoicesLoader.js";
import { invoices } from "./data/invoices.js";
import { INVOICES_URL } from "./data/useInvoices.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("InvoicesRoute (#307): a fetch-backed page with real loading and error states", () => {
  it("shows the loading state while the request is out, then the table", async () => {
    let answer: (r: Response) => void = () => {};
    const fetchMock = vi.fn(() => new Promise<Response>((r) => (answer = r)));
    vi.stubGlobal("fetch", fetchMock);
    render(<InvoicesRoute />);
    expect(screen.getByRole("status").textContent).toContain("Loading invoices");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Invoices"); // the same title literal as the loaded page (#375)
    expect(screen.queryByRole("table")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(INVOICES_URL, expect.anything());
    answer(new Response(JSON.stringify(invoices.slice(0, 2))));
    await screen.findByRole("table");
    expect(screen.getAllByRole("row")).toHaveLength(3);
  });

  it("shows the error state when the request fails with a 500 or a network error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    render(<InvoicesRoute />);
    expect((await screen.findByRole("alert")).textContent).toContain("We couldn't load your invoices");
    cleanup();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    render(<InvoicesRoute />);
    expect((await screen.findByRole("alert")).textContent).toContain("We couldn't load your invoices");
  });

  it("declared ?state= states render without a request", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<InvoicesRoute state="empty" />);
    expect(screen.getByText("No invoices yet")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
