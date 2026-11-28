import { describe, expect, it } from "vitest";
import { canBack, canForward, currentRoute, EMPTY_NAV, isCurrent, navReducer, pageItems, pathPart, routeOf, type NavState } from "./pages.js";

const seen = (s: NavState, route: string) => navReducer(s, { type: "seen", route });

describe("Pages nav stack (#264)", () => {
  it("pushes new routes, walks back and forward, and drops forward history on a new route", () => {
    let s = seen(seen(seen(EMPTY_NAV, "/invoices"), "/settings"), "/customers");
    expect(currentRoute(s)).toBe("/customers");
    expect(canBack(s)).toBe(true);
    expect(canForward(s)).toBe(false);

    s = navReducer(s, { type: "go", to: "back" });
    s = seen(s, "/settings");
    expect([currentRoute(s), canForward(s)]).toEqual(["/settings", true]);
    s = navReducer(s, { type: "go", to: "forward" });
    s = seen(s, "/customers");
    expect(currentRoute(s)).toBe("/customers");

    s = navReducer(s, { type: "go", to: "back" });
    s = seen(s, "/settings");
    s = seen(s, "/dashboard"); // a link clicked in the app
    expect(s.stack).toEqual(["/invoices", "/settings", "/dashboard"]);
    expect(canForward(s)).toBe(false);
  });

  it("ignores repeats and refuses back/forward with nowhere to go", () => {
    const one = seen(EMPTY_NAV, "/invoices");
    expect(seen(one, "/invoices")).toBe(one);
    expect(navReducer(one, { type: "go", to: "back" })).toBe(one);
    expect(navReducer(EMPTY_NAV, { type: "go", to: "forward" })).toBe(EMPTY_NAV);
    expect(currentRoute(EMPTY_NAV)).toBeNull();
  });

  it("routeOf / pathPart", () => {
    expect(routeOf("http://localhost:5173/invoices?state=empty#x")).toBe("/invoices?state=empty#x");
    expect(routeOf("nope")).toBeNull();
    expect(pathPart("/invoices?state=empty")).toBe("/invoices");
  });

  it("lists discovered routes, then visited ones that aren't among them", () => {
    const items = pageItems(
      [
        { path: "/invoices", label: "Invoices", dynamic: false, source: "link", file: "src/Nav.tsx", line: 3 },
        { path: "/invoices/:id", label: "Invoices / :id", dynamic: true, source: "router", file: "src/r.tsx", line: 9 },
      ],
      ["/invoices", "/invoices?state=empty", "/invoices/42", "/invoices/42"],
    );
    expect(items.map((i) => [i.route, i.origin])).toEqual([
      ["/invoices", "app"],
      ["/invoices/:id", "app"],
      ["/invoices?state=empty", "visited"],
      ["/invoices/42", "visited"],
    ]);
    expect(items[0]!.where).toBe("src/Nav.tsx:3");
    expect(isCurrent(items[0]!, "/invoices?state=empty")).toBe(true);
    expect(isCurrent(items[2]!, "/invoices")).toBe(false);
  });
});
