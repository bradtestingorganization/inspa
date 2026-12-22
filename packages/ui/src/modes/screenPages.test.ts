import { describe, expect, it, vi } from "vitest";
import { addedRoutes, makeScreenPage, proposedScreenRoute, routeLabel } from "./screenPages.js";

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

  it("labels a route", () => {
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
