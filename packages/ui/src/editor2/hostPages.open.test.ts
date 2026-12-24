// Opening a project that already has a layout (master doc › E03 Canvas SH-6): the pages host reads the routes for
// "Add N more" and saves nothing, so it must not mirror the layout it read over the frames: a move made
// while the routes were read would snap back to where the frames were.
import { renderHook, waitFor } from "@testing-library/react";
import { createDocStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";
import { docOf } from "./EditorHost.js";
import { usePagesHost } from "./hostPages.js";

const WS: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 2900, y: 1400, w: 1280, h: 800 },
  ],
};

describe("usePagesHost on an open with a saved layout", () => {
  it("keeps a frame moved while the routes were read, and still offers the missing pages", async () => {
    const doc = createDocStore();
    doc.getState().mirror({ ...docOf(WS, "http://localhost:5175"), loaded: true });
    let routesRead!: (v: { routes: { path: string }[] }) => void;
    const saveWorkspace = vi.fn(async (ws: WorkspaceDoc) => ws);
    const api = {
      getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5175" })),
      getWorkspace: vi.fn(async () => ({ workspace: WS, fresh: false })),
      saveWorkspace,
      getRoutes: vi.fn(() => new Promise((r) => (routesRead = r))),
    } as unknown as InspaApi;
    renderHook(() => usePagesHost(api, doc, ""));
    await waitFor(() => expect(routesRead).toBeTypeOf("function"));
    // The person moves Invoices while the routes are still being read.
    doc.getState().mirror({ frames: doc.getState().frames.map((f) => (f.id === "s2" ? { ...f, x: 1360, y: 0 } : f)) });
    routesRead({ routes: [{ path: "/dashboard" }, { path: "/invoices" }, { path: "/customers" }] });
    await waitFor(() => expect(doc.getState().pages.missing?.length ?? 0).toBeGreaterThan(0));
    expect(doc.getState().frames.find((f) => f.id === "s2")).toMatchObject({ x: 1360, y: 0 });
    expect(saveWorkspace).not.toHaveBeenCalled();
  });

  it("offers a page again once it is taken off the canvas, by its name", async () => {
    const doc = createDocStore();
    const api = {
      getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5175" })),
      getWorkspace: vi.fn(async () => ({ workspace: WS, fresh: false })),
      saveWorkspace: vi.fn(async (ws: WorkspaceDoc) => ws),
      getRoutes: vi.fn(async () => ({ routes: [{ path: "/dashboard" }, { path: "/invoices" }, { path: "/team", page: { component: "TeamPlansPage" } }] })),
    } as unknown as InspaApi;
    renderHook(() => usePagesHost(api, doc, ""));
    await waitFor(() => expect(doc.getState().pages.missing).toEqual(["/team"]));
    expect(doc.getState().pages.names).toEqual({ "/team": "Team plans" });
    const all = doc.getState().frames;
    doc.getState().mirror({ frames: all.filter((f) => f.route !== "/invoices") });
    expect(doc.getState().pages.missing).toEqual(["/invoices", "/team"]);
    doc.getState().mirror({ frames: all });
    expect(doc.getState().pages.missing).toEqual(["/team"]);
  });

  it("shows the design's pages when a design opened while the app's pages were being laid out", async () => {
    const doc = createDocStore();
    let appUrl = "http://localhost:5175";
    const api = {
      getConfig: vi.fn(async () => ({ appUrl })),
      getWorkspace: vi.fn(async () => ({ workspace: WS, fresh: true })),
      saveWorkspace: vi.fn(async (ws: WorkspaceDoc) => {
        appUrl = "http://localhost:6001";
        return ws;
      }),
      getRoutes: vi.fn(async () => ({ routes: [{ path: "/dashboard" }] })),
    } as unknown as InspaApi;
    renderHook(() => usePagesHost(api, doc, ""));
    await waitFor(() => expect(doc.getState().loaded).toBe(true));
    expect(doc.getState().frames.map((f) => f.src)).toEqual(["http://localhost:6001/dashboard"]);
  });
});
