// The sizes the check pass renders a step at (#444, master doc › E15 › RN-11 › Render: "the frames the step touched,
// in the states and sizes on the canvas"). The render itself, on a real browser and app, is in e2e/check-pass.spec.ts.
import { describe, expect, it } from "vitest";
import { checkViews, MAX_CHECK_VIEWS } from "./check-render.js";

describe("checkViews", () => {
  it("is the run's own frame first, then the canvas's other sizes of the same route, once each", () => {
    const canvas = [
      { route: "/invoices", width: 390, height: 844, theme: null, scheme: "dark" as const },
      { route: "/clients", width: 768, height: 1024, theme: null, scheme: null },
      { route: "/invoices/", width: 1280, height: 800, theme: null, scheme: null },
      { route: "/invoices#top", width: 390, height: 844, theme: null, scheme: "dark" as const },
      { route: "/invoices", width: 1280, height: 800, theme: "brand-b", scheme: null },
    ];
    expect(checkViews({ width: 1280, height: 800 }, "/invoices", canvas)).toEqual([
      { width: 1280, height: 800 },
      { width: 390, height: 844, scheme: "dark" },
      { width: 1280, height: 800, theme: "brand-b" },
    ]);
  });

  it("renders 1280×800 when the run names no frame, and the root route's frames when it names no route", () => {
    expect(checkViews(undefined, undefined)).toEqual([{ width: 1280, height: 800 }]);
    expect(checkViews(undefined, undefined, [{ route: "/", width: 390, height: 844, theme: null, scheme: null }])).toEqual([
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
    ]);
  });

  it("keeps to the budget: at most MAX_CHECK_VIEWS sizes", () => {
    const canvas = Array.from({ length: 10 }, (_, i) => ({ route: "/", width: 400 + i * 100, height: 800, theme: null, scheme: null }));
    const views = checkViews({ width: 1280, height: 800, theme: "dark" }, "/", canvas);
    expect(views).toHaveLength(MAX_CHECK_VIEWS);
    expect(views[0]).toEqual({ width: 1280, height: 800, theme: "dark" });
  });
});
