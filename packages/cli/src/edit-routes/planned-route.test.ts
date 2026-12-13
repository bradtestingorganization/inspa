// #1582 (V3-10 History): the screen an open run's plan changes, which its step records and is pictured at.
import { describe, expect, it } from "vitest";
import { plannedRoute } from "./request.js";

const screens = [
  { route: "/invoices", file: "src/billing/InvoicesPage.tsx" },
  { route: "/customers", file: "src/customers/CustomersPage.tsx" },
  { route: "/invoices/:id", file: "src/billing/InvoiceDetail.tsx" },
];

describe("plannedRoute (#1582)", () => {
  it("is the first screen the plan names", () => {
    expect(plannedRoute({ items: [{ file: "src/customers/CustomersPage.tsx", screen: "/customers" }] }, screens)).toBe("/customers");
    expect(
      plannedRoute(
        {
          items: [
            { file: "src/App.tsx", screen: "*" },
            { file: "src/billing/InvoicesPage.tsx", screen: "/invoices" },
          ],
        },
        screens,
        "/customers",
      ),
    ).toBe("/invoices");
  });

  it("finds the screen by its page file when the plan names no screen (Plan first's approved files)", () => {
    expect(plannedRoute({ items: [{ file: "src/lib/format.ts" }, { file: "src/customers/CustomersPage.tsx" }] }, screens)).toBe("/customers");
  });

  it("falls back to the screen in focus for a plan about every screen, else none", () => {
    expect(plannedRoute({ items: [{ file: "src/App.tsx", screen: "*" }] }, screens, "/customers")).toBe("/customers");
    expect(plannedRoute({ items: [{ file: "src/App.tsx", screen: "*" }] }, screens)).toBeUndefined();
    expect(plannedRoute({ items: [{ file: "src/Counter.tsx" }] }, [])).toBeUndefined();
  });

  it("never picks a route a picture can't open", () => {
    expect(plannedRoute({ items: [{ file: "src/billing/InvoiceDetail.tsx", screen: "/invoices/:id" }] }, screens)).toBeUndefined();
    expect(plannedRoute({ items: [{ file: "src/billing/InvoiceDetail.tsx" }] }, screens)).toBeUndefined();
    expect(plannedRoute({ items: [{ file: "x.tsx", screen: "//evil.example" }] }, screens)).toBeUndefined();
    expect(plannedRoute({ items: [{ file: "src/App.tsx", screen: "*" }] }, screens, "/invoices/:id")).toBeUndefined();
  });
});
