// The pages' grid on a first open, and what happens to it later: nothing moves, new pages go at the end, and a route
// with parameters keeps its box, which an example fills in place.
import { renderHook, waitFor } from "@testing-library/react";
import { createDocStore, gridAt } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";
import { pageGrid, usePagesHost, withPages } from "./hostPages.js";

const DEFAULT: WorkspaceDoc = { schemaVersion: 2, screens: [{ id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] };
const ROUTES = ["/", "/invoices", "/invoices/:id", "/team"].map((path) => ({ path }));
const start = pageGrid(
  DEFAULT,
  ROUTES.map((r) => r.path),
  3,
);

describe("withPages", () => {
  it("adds a page at the end and moves nothing", () => {
    const next = withPages(start, ["/plans", "/team"], ROUTES);
    expect(next.screens.slice(0, 4)).toEqual(start.screens);
    expect(next.screens.slice(4)).toMatchObject([{ id: "s5", route: "/plans", ...gridAt(4, 3) }]);
    expect(withPages(start, ["/team"], ROUTES)).toBe(start);
  });
  it("an example fills its route's box in place; a second one is a page of its own", () => {
    // Named after its component: "7" says nothing.
    const detail = [...ROUTES.filter((r) => r.path !== "/invoices/:id"), { path: "/invoices/:id", page: { component: "InvoiceDetailPage" } }];
    expect(withPages(start, ["/invoices/7"], detail).screens.find((s) => s.route === "/invoices/7")).toMatchObject({ label: "Invoice detail" });
    const one = withPages(start, ["/invoices/7"], ROUTES);
    expect(one.screens).toEqual(start.screens.map((s) => (s.id === "s3" ? { ...s, route: "/invoices/7" } : s)));
    expect(withPages(one, ["/invoices/8"], ROUTES).screens).toHaveLength(5);
  });
});

describe("a first open", () => {
  it("shows the canvas once, with every page in its place", async () => {
    const doc = createDocStore();
    const seen: string[] = [];
    doc.subscribe((s) => s.loaded && seen.push(s.frames.map((f) => `${f.route}@${f.x},${f.y}`).join(" ")));
    const saveWorkspace = vi.fn(async (ws: WorkspaceDoc) => ws);
    const api = {
      getConfig: async () => ({ appUrl: null }),
      getWorkspace: async () => ({ workspace: DEFAULT, fresh: true }),
      getRoutes: async () => ({ routes: ROUTES }),
      saveWorkspace,
    } as unknown as InspaApi;
    renderHook(() => usePagesHost(api, doc, ""));
    await waitFor(() => expect(doc.getState().loaded).toBe(true));
    expect(new Set(seen).size).toBe(1);
    expect(doc.getState().frames.map((f) => f.route)).toEqual(ROUTES.map((r) => r.path));
    expect(saveWorkspace).toHaveBeenCalledTimes(1);
  });

  it("still opens when the layout cannot be saved", async () => {
    const doc = createDocStore();
    const api = {
      getConfig: async () => ({ appUrl: null }),
      getWorkspace: async () => ({ workspace: DEFAULT, fresh: true }),
      getRoutes: async () => ({ routes: ROUTES }),
      saveWorkspace: async () => Promise.reject(new Error("read only")),
    } as unknown as InspaApi;
    renderHook(() => usePagesHost(api, doc, ""));
    await waitFor(() => expect(doc.getState().loaded).toBe(true));
    expect(doc.getState().frames.map((f) => f.route)).toEqual(["/"]);
  });
});
