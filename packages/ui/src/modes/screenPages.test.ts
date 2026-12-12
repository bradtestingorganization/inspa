import { describe, expect, it, vi } from "vitest";
import type { WorkspaceDoc } from "../canvasModel.js";
import { addedRoutes, makeScreenPage, proposedScreenRoute, routeLabel, withAddedScreens } from "./screenPages.js";

const ws = (routes: string[]): WorkspaceDoc =>
  ({
    schemaVersion: 2,
    screens: routes.map((route, i) => ({ id: `s${i + 1}`, route, viewport: "desktop", x: i * 1440, y: 0, w: 1280, h: 800 })),
    flows: [],
  }) as unknown as WorkspaceDoc;

describe("SR-6 screen pages", () => {
  it("proposes a route from the screen's name", () => {
    expect(proposedScreenRoute("Pricing")).toBe("/pricing");
    expect(proposedScreenRoute("New screen")).toBe("/new-screen");
    expect(proposedScreenRoute("  ")).toBe("");
  });

  it("finds the routes a run added, not links or dynamic ones", () => {
    const before = [{ path: "/" }, { path: "/projects" }];
    const after = [
      { path: "/" },
      { path: "/projects" },
      { path: "/pricing", source: "router" },
      { path: "/pricing", source: "router" },
      { path: "/plans/:id", source: "router", dynamic: true },
      { path: "/help", source: "link" },
    ];
    expect(addedRoutes(before, after)).toEqual(["/pricing"]);
    expect(addedRoutes(after, after)).toEqual([]);
  });

  it("adds a labelled screen per added route, below the others, and none for a route already shown", () => {
    const start = ws(["/", "/projects"]);
    const next = withAddedScreens(start, ["/pricing", "/projects"]);
    expect(next.screens).toHaveLength(3);
    const added = next.screens[2]!;
    expect(added).toMatchObject({ route: "/pricing", label: "Pricing" });
    for (const s of start.screens) expect(added.x < s.x + s.w && s.x < added.x + added.w && added.y < s.y + s.h && s.y < added.y + added.h).toBe(false);
    expect(withAddedScreens(start, ["/projects"])).toBe(start);
    expect(routeLabel("/team-plans")).toBe("Team plans");
    expect(routeLabel("/")).toBe("Home");
  });

  it("posts Make it real and reads a refusal in the daemon's words", async () => {
    const ok = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            route: "/pricing",
            file: "src/pages/Pricing.tsx",
            component: "Pricing",
            files: [],
            message: "Made Pricing a page at /pricing",
          }),
        ),
    );
    await expect(makeScreenPage({ name: "Pricing" }, ok as unknown as typeof fetch)).resolves.toMatchObject({ ok: true, route: "/pricing" });
    expect(ok).toHaveBeenCalledWith("/api/drafts/make-page", expect.objectContaining({ method: "POST", body: JSON.stringify({ name: "Pricing" }) }));
    // An HTML/CSS project's "Add to the menu" (C07, #1452) goes in the same request: one step.
    await makeScreenPage({ name: "Pricing", route: "/pricing", menu: true }, ok as unknown as typeof fetch);
    expect(ok).toHaveBeenLastCalledWith(
      "/api/drafts/make-page",
      expect.objectContaining({ body: JSON.stringify({ name: "Pricing", route: "/pricing", menu: true }) }),
    );
    const no = vi.fn(
      async () => new Response(JSON.stringify({ ok: false, reason: "no-router", error: "This app has no router config inspa can read" }), { status: 422 }),
    );
    await expect(makeScreenPage({ name: "Pricing" }, no as unknown as typeof fetch)).resolves.toEqual({
      ok: false,
      reason: "no-router",
      error: "This app has no router config inspa can read",
    });
    const down = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(makeScreenPage({ name: "Pricing" }, down as unknown as typeof fetch)).resolves.toEqual({ ok: false, error: "inspa isn't answering" });
  });
});
