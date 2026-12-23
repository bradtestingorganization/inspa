// The first open of an app with no routes (#1543, master doc › E03 Canvas SH-6): the pages host keeps the default
// layout's one `/` screen and says so (doc.pages.noRoutes), saving nothing; closing the card saves the layout as it is,
// so the next open is not a first run and the card stays closed. An app with pages, or a saved layout, never says so.
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { createDocStore, SHOW_FRAMES_EVENT } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";
import { docOf } from "./EditorHost.js";
import { HISTORY_MOVED_EVENT, usePagesHost } from "./hostPages.js";
import { ROUTES_ADDED_EVENT } from "./hostRuns.js";

const DEFAULT: WorkspaceDoc = { schemaVersion: 2, screens: [{ id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] };

function host(opts: { fresh: boolean; router: string; routes: { path: string; dynamic?: boolean }[]; empty?: boolean; blank?: boolean }) {
  const doc = createDocStore();
  // An empty layout is not shown before the app's pages are known (EditorHost.tsx).
  if (!opts.blank) doc.getState().mirror({ ...docOf(DEFAULT, "http://localhost:5175"), loaded: true });
  let saved: WorkspaceDoc | null = opts.empty ? { ...DEFAULT, screens: [] } : null;
  const saveWorkspace = vi.fn(async (ws: WorkspaceDoc) => (saved = ws));
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5175" })),
    getWorkspace: vi.fn(async () => ({ workspace: saved ?? DEFAULT, ...(saved || !opts.fresh ? {} : { fresh: true }) })),
    saveWorkspace,
    getRoutes: vi.fn(async () => ({ router: opts.router, routes: opts.routes, ...(opts.blank ? { empty: true } : {}) })),
  } as unknown as InspaApi;
  const { result } = renderHook(() => usePagesHost(api, doc, ""));
  return { doc, saveWorkspace, result };
}

describe("usePagesHost on the first open of an app with no routes (#1543)", () => {
  it("keeps the one / screen, says there are no routes, and saves nothing", async () => {
    const { doc, saveWorkspace } = host({ fresh: true, router: "none", routes: [] });
    await waitFor(() => expect(doc.getState().pages.noRoutes).toBe(true));
    expect(doc.getState().frames.map((f) => f.route)).toEqual(["/"]);
    expect(saveWorkspace).not.toHaveBeenCalled();
  });

  it("closing the card hides it at once and saves the layout as it is, so a reopen is not a first run", async () => {
    const { doc, saveWorkspace, result } = host({ fresh: true, router: "none", routes: [] });
    await waitFor(() => expect(doc.getState().pages.noRoutes).toBe(true));
    result.current.dismissNoRoutes!();
    expect(doc.getState().pages.noRoutes).toBe(false);
    await waitFor(() => expect(saveWorkspace).toHaveBeenCalledTimes(1));
    expect(saveWorkspace.mock.calls[0]![0]).toEqual(DEFAULT);
    // The save does not bring the card back, nor move the frame.
    await waitFor(() => expect(doc.getState().pages.noRoutes).toBeFalsy());
    expect(doc.getState().frames.map((f) => [f.route, f.x, f.y])).toEqual([["/", 0, 0]]);
  });

  it("an app with pages lays them out and never says there are no routes", async () => {
    const { doc, saveWorkspace } = host({ fresh: true, router: "react-router", routes: [{ path: "/" }, { path: "/projects" }] });
    await waitFor(() => expect(saveWorkspace).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        doc
          .getState()
          .frames.map((f) => f.route)
          .sort(),
      ).toEqual(["/", "/projects"]),
    );
    expect(doc.getState().pages.noRoutes).toBeFalsy();
  });

  it("an app whose routes all take parameters has routes: no card", async () => {
    const { doc } = host({ fresh: true, router: "react-router", routes: [{ path: "/invoices/:id", dynamic: true }] });
    await waitFor(() => expect(doc.getState().pages.missing).toEqual([]));
    await waitFor(() => expect(doc.getState().frames.map((f) => f.route)).toEqual(["/", "/invoices/:id"]));
    expect(doc.getState().frames[1]!.src).toBeNull();
    expect(doc.getState().pages.noRoutes).toBeFalsy();
  });

  it("a canvas whose last page was removed opens with the app's pages again", async () => {
    const { doc } = host({ fresh: false, router: "none", routes: [], empty: true });
    await waitFor(() => expect(doc.getState().frames.map((f) => f.route)).toEqual(["/"]));
    expect(doc.getState().pages.noRoutes).toBeFalsy();
  });

  it("pages a change added come onto the canvas, beside the one there, and the canvas is asked to show them", async () => {
    const { doc } = host({ fresh: false, router: "react-router", routes: [{ path: "/" }, { path: "/cart" }, { path: "/products/:id", dynamic: true }] });
    await waitFor(() => expect(doc.getState().pages.missing).toEqual(["/cart", "/products/:id"]));
    const shown = new Promise((r) => window.addEventListener(SHOW_FRAMES_EVENT, (e) => r((e as CustomEvent).detail), { once: true }));
    window.dispatchEvent(new CustomEvent(ROUTES_ADDED_EVENT, { detail: { routes: ["/cart", "/products/:id"] } }));
    expect(await shown).toEqual({ ids: ["s2", "s3"] });
    expect(doc.getState().frames.map((f) => [f.route, f.y])).toEqual([
      ["/", 0],
      ["/cart", 0],
      ["/products/:id", 0],
    ]);
  });

  it("a new project with no page opens empty, gets its first page, and is empty again when that is undone", async () => {
    for (const fresh of [true, false]) {
      const opts = { fresh, router: "react-router", routes: [] as { path: string }[], empty: !fresh, blank: true };
      const { doc } = host(opts);
      const now = () => ({ frames: doc.getState().frames.map((f) => f.route), blank: doc.getState().pages.blank === true });
      await waitFor(() => expect(doc.getState().pages.blank).toBe(true));
      expect(now().frames).toEqual([]);
      expect(doc.getState().pages.noRoutes).toBeFalsy();
      const move = async (event: Event, pages: string[]) => {
        Object.assign(opts, { routes: pages.map((path) => ({ path })), blank: !pages.length });
        window.dispatchEvent(event);
        await waitFor(() => expect(now()).toEqual({ frames: pages, blank: !pages.length }));
      };
      await move(new CustomEvent(ROUTES_ADDED_EVENT, { detail: { routes: ["/"] } }), ["/"]);
      await move(new Event(HISTORY_MOVED_EVENT), []);
      await move(new Event(HISTORY_MOVED_EVENT), ["/"]);
      cleanup();
    }
  });

  it("undoing the change that added a page takes it off the canvas, with its detail page; redo brings it back", async () => {
    const orders = [{ path: "/" }, { path: "/orders" }];
    const opts = { fresh: false, router: "links", routes: orders };
    const { doc } = host(opts);
    await waitFor(() => expect(doc.getState().pages.missing).toEqual(["/orders"]));
    const routes = () => doc.getState().frames.map((f) => f.route);
    window.dispatchEvent(new CustomEvent(ROUTES_ADDED_EVENT, { detail: { routes: ["/orders", "/orders/:id"] } }));
    await waitFor(() => expect(routes()).toEqual(["/", "/orders", "/orders/:id"]));
    doc.getState().mirror({ frames: doc.getState().frames.map((f) => (f.route === "/orders" ? { ...f, x: 5000 } : f)) });
    opts.routes = [{ path: "/" }];
    window.dispatchEvent(new Event(HISTORY_MOVED_EVENT));
    await waitFor(() => expect(routes()).toEqual(["/"]));
    opts.routes = orders;
    window.dispatchEvent(new Event(HISTORY_MOVED_EVENT));
    await waitFor(() => expect(routes()).toEqual(["/", "/orders", "/orders/:id"]));
    expect(doc.getState().frames[1]).toMatchObject({ x: 5000 });
  });

  it("a deleted page leaves the canvas though a menu still links to it", async () => {
    const opts = { fresh: false, router: "react-router", routes: [{ path: "/" }, { path: "/orders", source: "router" }] };
    const { doc } = host(opts);
    await waitFor(() => expect(doc.getState().pages.missing).toEqual(["/orders"]));
    const routes = () => doc.getState().frames.map((f) => f.route);
    window.dispatchEvent(new CustomEvent(ROUTES_ADDED_EVENT, { detail: { routes: ["/orders"] } }));
    await waitFor(() => expect(routes()).toEqual(["/", "/orders"]));
    opts.routes = [{ path: "/" }, { path: "/orders", source: "link" }];
    window.dispatchEvent(new Event(HISTORY_MOVED_EVENT));
    await waitFor(() => expect(routes()).toEqual(["/"]));
    expect(doc.getState().pages.missing).toEqual([]);
    opts.routes = [{ path: "/" }, { path: "/orders", source: "router" }];
    window.dispatchEvent(new Event(HISTORY_MOVED_EVENT));
    await waitFor(() => expect(routes()).toEqual(["/", "/orders"]));
  });

  it("a reopen of a saved layout with no routes shows no card", async () => {
    const { doc } = host({ fresh: false, router: "none", routes: [] });
    await waitFor(() => expect(doc.getState().pages.missing).toEqual([]));
    await new Promise((r) => setTimeout(r, 20));
    expect(doc.getState().pages.noRoutes).toBeFalsy();
  });
});
