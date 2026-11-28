import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "./App.js";
import { InvoicesPage, parsePageState } from "./billing/InvoicesPage.js";
import { invoices } from "./data/invoices.js";

afterEach(cleanup);

describe("fixtures", () => {
  it("cover realistic edge cases", () => {
    expect(invoices.length).toBeGreaterThanOrEqual(12);
    expect(new Set(invoices.map((i) => i.status))).toEqual(new Set(["Paid", "Pending", "Overdue"]));
    expect(Math.max(...invoices.map((i) => i.customer.length))).toBeGreaterThan(60);
    expect(invoices.some((i) => i.amountCents === 123_456_789)).toBe(true);
  });

  it("renders the large amount formatted", () => {
    render(<InvoicesPage />);
    expect(screen.getByText("$1,234,567.89")).toBeTruthy();
  });
});

describe("parsePageState", () => {
  it("reads ?state= and defaults to normal", () => {
    expect(parsePageState("")).toBe("normal");
    expect(parsePageState("?state=empty")).toBe("empty");
    expect(parsePageState("?state=error")).toBe("error");
    expect(parsePageState("?state=bogus")).toBe("normal");
  });
});

/** Every state must keep click-to-source working: elements carry data-inspa-src. */
function expectStamped(el: Element, file: string) {
  expect(el.getAttribute("data-inspa-src")).toMatch(new RegExp(`^${file.replace(/\./g, "\\.")}:\\d+:\\d+$`));
}

describe("page states", () => {
  it("normal: table with stamped rows", () => {
    render(<InvoicesPage state="normal" />);
    const table = screen.getByRole("table");
    expectStamped(table, "src/billing/InvoiceTable.tsx");
    expect(table.getAttribute("data-inspa-component")).toBe("InvoiceTable");
    expect(screen.getAllByRole("row")).toHaveLength(invoices.length + 1);
  });

  it("empty: stamped empty message, no table", () => {
    render(<InvoicesPage state="empty" />);
    expect(screen.queryByRole("table")).toBeNull();
    const msg = screen.getByRole("status");
    expect(within(msg).getByText("No invoices yet")).toBeTruthy();
    expectStamped(msg, "src/components/StateMessage.tsx");
    expect(msg.getAttribute("data-inspa-component")).toBe("StateMessage");
    expect(screen.getByText(/^0 invoices/)).toBeTruthy();
  });

  it("error: stamped alert with a retry button, no table", () => {
    render(<InvoicesPage state="error" />);
    expect(screen.queryByRole("table")).toBeNull();
    const alert = screen.getByRole("alert");
    expect(alert.className).toContain("state-message--danger");
    expectStamped(alert, "src/components/StateMessage.tsx");
    const retry = within(alert).getByRole("button", { name: "Try again" });
    expect(retry.getAttribute("data-inspa-usage")).toMatch(/^src\/billing\/InvoicesPage\.tsx:\d+:\d+$/);
  });
});

describe("App ?state=", () => {
  beforeEach(() => window.history.replaceState(null, "", "/"));

  it("keeps the query string when redirecting / to /invoices", () => {
    window.history.replaceState(null, "", "/?state=empty");
    render(<App />);
    expect(window.location.pathname + window.location.search).toBe("/invoices?state=empty");
    expect(screen.getByText("No invoices yet")).toBeTruthy();
  });

  it("renders the error state", () => {
    window.history.replaceState(null, "", "/invoices?state=error");
    render(<App />);
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
