// The app's pages on the canvas: a grid shaped to the free area, later pages after it, and examples for `/invoices/:id`.
import { describe, expect, it } from "vitest";
import {
  examplesFromLinks,
  gridAt,
  gridColumns,
  matchRoute,
  missingPages,
  needsExample,
  nextPlace,
  PAGE_GAP_X,
  PAGE_GAP_Y,
  PAGE_H,
  PAGE_W,
  pagesOf,
} from "./routes.js";

const ROUTES = [{ path: "/" }, { path: "/invoices" }, { path: "/invoices/:id" }, { path: "/invoices/new" }];
const box = (i: number, cols: number) => ({ ...gridAt(i, cols), w: PAGE_W, h: PAGE_H });

describe("gridColumns", () => {
  it("fills the free area best: three across for 8 pages beside the panel, more for more pages or a wider window", () => {
    expect(gridColumns(8, { w: 1100, h: 790 })).toBe(3);
    expect(gridColumns(24, { w: 1100, h: 790 })).toBe(5);
    expect(gridColumns(24, { w: 2400, h: 790 })).toBe(8);
    expect(gridColumns(1, { w: 1100, h: 790 })).toBe(1);
  });
});

describe("nextPlace", () => {
  it("goes on in the last row, then starts a new one under the first column", () => {
    const five = [0, 1, 2, 3, 4].map((i) => box(i, 3));
    expect(nextPlace(five)).toEqual(gridAt(5, 3));
    expect(nextPlace([...five, box(5, 3)])).toEqual(gridAt(6, 3));
    expect(nextPlace([])).toEqual({ x: 0, y: 0 });
    // The first page goes beside a drawing of it.
    expect(nextPlace([], [{ x: 140, y: 63, w: 500, h: 400 }])).toEqual({ x: 640 + PAGE_GAP_X, y: 63 });
    // One page alone is no column to go on under.
    expect(nextPlace([box(0, 3)])).toEqual(gridAt(1, 3));
  });
  it("starts a new row under everything when something else is in the place", () => {
    const five = [0, 1, 2, 3, 4].map((i) => box(i, 3));
    const draft = { x: 2 * (PAGE_W + PAGE_GAP_X) + 100, y: PAGE_H + PAGE_GAP_Y + 50, w: 400, h: 2000 };
    expect(nextPlace(five, [...five, draft])).toEqual({ x: 0, y: draft.y + draft.h + PAGE_GAP_Y });
  });
});

describe("the app's pages", () => {
  it("are in route order, with the error pages last", () => {
    const routes = ["/", "/401", "/404", "/apps", "/errors/:code", "/not-found", "/orders/404-lamp", "/tasks"].map((path) => ({ path }));
    expect(pagesOf(routes)).toEqual(["/", "/apps", "/orders/404-lamp", "/tasks", "/401", "/404", "/errors/:code", "/not-found"]);
  });
});

describe("routes with parameters", () => {
  it("have a page of their own on the canvas, which an example of them fills", () => {
    expect(needsExample("/invoices/:id")).toBe(true);
    expect(needsExample("/docs/*")).toBe(true);
    expect(needsExample("/invoices/7?at=10:30")).toBe(false);
    expect(pagesOf([...ROUTES, { path: "/invoices" }])).toEqual(ROUTES.map((r) => r.path));
    expect(missingPages([{ route: "/" }, { route: "/invoices/7" }], ROUTES)).toEqual(["/invoices", "/invoices/new"]);
    expect(matchRoute("/invoices/:id", "/invoices/7")).toBe(true);
  });
  it("take the first link that is theirs and not a page of its own", () => {
    const links = { "/invoices": { links: ["/invoices/new", "/invoices/7", "/invoices/8"], nav: ["/"] } };
    expect(examplesFromLinks([{ route: "/invoices/:id" }], ROUTES, links)).toEqual(["/invoices/7"]);
    expect(examplesFromLinks([{ route: "/invoices/3" }], ROUTES, links)).toEqual([]);
  });

  it("are made with what stands in the same place of another link", () => {
    const routes = [{ path: "/users/:id" }, { path: "/users/:id/edit" }, { path: "/teams/:id" }, { path: "/files/*" }];
    const have = [{ route: "/users/:id/edit" }, { route: "/teams/:id" }, { route: "/files/*" }];
    expect(examplesFromLinks(have, routes, { "/": { links: ["/users/7"], nav: [] } })).toEqual(["/users/7/edit"]);
  });
});
