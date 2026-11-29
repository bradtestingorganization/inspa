import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { InvoiceTable } from "./billing/InvoiceTable.js";
import { invoices } from "./data/invoices.js";

afterEach(cleanup);

describe("InvoiceTable", () => {
  it("renders a header row and one row per invoice", () => {
    render(<InvoiceTable invoices={invoices} />);
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual(["Customer", "Amount", "Due", "Status"]);
    expect(screen.getAllByRole("row")).toHaveLength(invoices.length + 1);
  });

  it("formats amount and due date and shows a status pill", () => {
    render(<InvoiceTable invoices={invoices} />);
    const row = screen.getByText("Northwind Traders").closest("tr")!;
    const cells = within(row).getAllByRole("cell");
    expect(cells[1]!.textContent).toBe("$12,500.00");
    expect(cells[2]!.textContent).toBe("Nov 1, 2026");
    expect(within(row).getByText("Paid").className).toContain("pill--paid");
  });
});

describe("App", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    // The Invoices page loads its data with fetch (#307).
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(invoices))));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("redirects / to /invoices and renders header, sidebar and table", async () => {
    render(<App />);
    await screen.findByRole("table");
    expect(window.location.pathname).toBe("/invoices");
    expect(screen.getByRole("heading", { level: 1, name: "Invoices" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Invoices" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getAllByText("Overdue").length).toBeGreaterThan(0);
  });

  it("navigates via the sidebar without a reload", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("link", { name: "Customers" }));
    expect(window.location.pathname).toBe("/customers");
    expect(screen.getByRole("heading", { level: 1, name: "Customers" })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
