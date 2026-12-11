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

  // SR-7 (#1137): every nav route draws its own page file, so a screen's edits stay on that screen.
  it("renders a page of its own for each nav route", () => {
    render(<App />);
    const go = (name: string) => fireEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name }));
    go("Dashboard");
    expect(screen.getByRole("heading", { level: 1, name: "Dashboard" })).toBeTruthy();
    expect(screen.getByText("$1,276,372.88")).toBeTruthy(); // Paid: 12,500.00 + 18,304.99 + 1,234,567.89 + 11,000.00
    go("Customers");
    expect(screen.getByText("12 customers")).toBeTruthy();
    expect(screen.getAllByRole("listitem").some((li) => li.textContent?.includes("Hooli Cloud"))).toBe(true);
    go("Settings");
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
    expect((screen.getByLabelText("Company name") as HTMLInputElement).value).toBe("Ledgerly Inc.");
    expect(screen.queryByText("Nothing here yet.")).toBeNull();
  });
});
