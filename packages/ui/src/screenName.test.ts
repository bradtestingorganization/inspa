import { describe, expect, it } from "vitest";
import { defaultScreenName, nameFromComponent, nameFromRoute, screenName, typedName } from "./screenName.js";

describe("nameFromRoute (AU-1)", () => {
  it("names the root Home", () => {
    expect(nameFromRoute("/")).toBe("Home");
    expect(nameFromRoute("")).toBe("Home");
    expect(nameFromRoute("/?tab=all")).toBe("Home");
  });
  it("uses the last segment, capitalised", () => {
    expect(nameFromRoute("/invoices")).toBe("Invoices");
    expect(nameFromRoute("/dashboard")).toBe("Dashboard");
    expect(nameFromRoute("/settings/billing")).toBe("Billing");
    expect(nameFromRoute("/settings/billing/")).toBe("Billing");
  });
  it("drops params and route groups", () => {
    expect(nameFromRoute("/invoices/:id")).toBe("Invoices");
    expect(nameFromRoute("/blog/[...slug]")).toBe("Blog");
    expect(nameFromRoute("/(marketing)/pricing")).toBe("Pricing");
    expect(nameFromRoute("/posts/$postId")).toBe("Posts");
    expect(nameFromRoute("/:id")).toBe("Home");
    expect(nameFromRoute("/*")).toBe("Home");
  });
  it("turns kebab and snake case into words, and drops query and hash", () => {
    expect(nameFromRoute("/api-keys")).toBe("Api keys");
    expect(nameFromRoute("/team_members?x=1#top")).toBe("Team members");
    expect(nameFromRoute("/caf%C3%A9")).toBe("Café");
  });
});

describe("nameFromComponent (AU-1)", () => {
  it("drops the Page suffix and splits words in sentence case", () => {
    expect(nameFromComponent("InvoicesPage")).toBe("Invoices");
    expect(nameFromComponent("InvoiceDetailPage")).toBe("Invoice detail");
    expect(nameFromComponent("SettingsScreen")).toBe("Settings");
    expect(nameFromComponent("APIKeysView")).toBe("API keys");
    expect(nameFromComponent("Dashboard")).toBe("Dashboard");
  });
  it("names nothing for a generic or missing component", () => {
    expect(nameFromComponent("Page")).toBeNull();
    expect(nameFromComponent("default")).toBeNull();
    expect(nameFromComponent(undefined)).toBeNull();
    expect(nameFromComponent("not a name")).toBeNull();
  });
});

describe("defaultScreenName and screenName (AU-1)", () => {
  it("prefers the page component, else the route", () => {
    expect(defaultScreenName("/invoices", "InvoicesPage")).toBe("Invoices");
    expect(defaultScreenName("/billing", "Page")).toBe("Billing");
    expect(defaultScreenName("/billing")).toBe("Billing");
  });
  it("keeps a typed name, and treats a label that repeats the route as none", () => {
    expect(screenName({ route: "/invoices", label: "Money in" })).toBe("Money in");
    expect(screenName({ route: "/invoices", label: "/invoices" })).toBe("Invoices");
    expect(screenName({ route: "/invoices", label: "  " })).toBe("Invoices");
    expect(screenName({ route: "/invoices" }, "BillsPage")).toBe("Bills");
    expect(typedName("/invoices", "/invoices")).toBeNull();
    expect(typedName(" Overdue ", "/invoices")).toBe("Overdue");
  });
});
