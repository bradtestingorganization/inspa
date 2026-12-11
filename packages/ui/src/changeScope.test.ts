import { describe, expect, it } from "vitest";
import { changeScopes, groupChanges, isSystemFile, pageOf, routesOfFile, screenLabel, screenTitles } from "./changeScope.js";

const step = (n: number, over: Record<string, unknown> = {}) => ({ n, kind: "prompt", at: "", ...over });

describe("changeScopes", () => {
  it("tokens, global styles and shared components are the design system; the rest belong to their screen", () => {
    expect(changeScopes(step(1, { kind: "tokens", route: "/pricing" }))).toEqual([{ kind: "system" }]);
    expect(changeScopes(step(2, { route: "/pricing", files: ["src/styles/tokens.css", "tailwind.config.ts"] }))).toEqual([{ kind: "system" }]);
    expect(changeScopes(step(3, { route: "/pricing", files: ["src/index.css"] }))).toEqual([{ kind: "system" }]);
    expect(changeScopes(step(4, { route: "/pricing", files: ["src/components/Button.tsx"] }))).toEqual([{ kind: "system" }]);
    expect(changeScopes(step(5, { route: "/pricing?__inspa_state=empty#plans", files: ["src/pages/Pricing.tsx"] }))).toEqual([
      { kind: "screen", route: "/pricing" },
    ]);
    // A prompt on a screen that also edited a shared component: in both.
    expect(changeScopes(step(6, { route: "/pricing", files: ["src/pages/Pricing.tsx", "src/components/Button.tsx"] }))).toEqual([
      { kind: "system" },
      { kind: "screen", route: "/pricing" },
    ]);
    // No page and no shared file: the whole app.
    expect(changeScopes(step(7, { files: ["src/lib/format.ts"] }))).toEqual([{ kind: "app" }]);
    expect(changeScopes(step(8, { route: "/" }))).toEqual([{ kind: "screen", route: "/" }]);
    expect(pageOf("settings")).toBe("/settings");
  });

  it("a change that edited other screens' page files lists under each of them", () => {
    const routes = ["/", "/pricing", "/settings/billing"];
    expect(changeScopes(step(1, { route: "/pricing", files: ["src/pages/Pricing.tsx", "src/pages/BillingPage.tsx", "src/pages/Home.tsx"] }), routes)).toEqual([
      { kind: "screen", route: "/pricing" },
      { kind: "screen", route: "/settings/billing" },
      { kind: "screen", route: "/" },
    ]);
    expect(routesOfFile("app/pricing/page.tsx", routes)).toEqual(["/pricing"]);
    expect(routesOfFile("src/lib/pricing-math.ts", routes)).toEqual([]);
  });

  it("knows design-system files", () => {
    expect(isSystemFile("src/components/ui/button.tsx")).toBe(true);
    expect(isSystemFile("components/Card.tsx")).toBe(true);
    expect(isSystemFile("src/theme.ts")).toBe(true);
    expect(isSystemFile("src/app/pricing/components/Plan.tsx")).toBe(false);
    expect(isSystemFile("src/pages/Pricing.tsx")).toBe(false);
  });
});

describe("groupChanges", () => {
  it("the design system first, then screens in order of first change, then the whole app; step 0 left out", () => {
    const groups = groupChanges([
      step(5, { route: "/a" }),
      step(4, { kind: "tokens" }),
      step(3, { route: "/b" }),
      step(2, { route: "/a?x=1" }),
      step(1, { files: ["src/x.ts"] }),
      step(0),
    ]);
    expect(groups.map((g) => [g.label, g.steps.map((s) => s.n)])).toEqual([
      ["Design system", [4]],
      ["/a", [5, 2]],
      ["/b", [3]],
      ["Whole app", [1]],
    ]);
  });

  it("labels screens with their canvas title, and says where else a change is", () => {
    const titles = screenTitles([
      { route: "/pricing", label: "Pricing" },
      { route: "/pricing", label: "Pricing (dark)" },
      { route: "/about" },
      { route: "/pricing", label: "Main", branch: "main" },
    ]);
    expect([...titles]).toEqual([
      ["/pricing", "Pricing"],
      ["/about", "About"],
    ]);
    // AU-1: an unnamed screen reads as its readable default, beside its route.
    expect(screenLabel("/about", titles)).toBe("About · /about");
    const groups = groupChanges(
      [step(2, { route: "/pricing", files: ["src/pages/Pricing.tsx", "src/pages/About.tsx", "src/components/Nav.tsx"] }), step(1, { route: "/about" })],
      { titles },
    );
    expect(groups.map((g) => [g.label, g.steps.map((s) => s.n), [...g.also]])).toEqual([
      ["Design system", [2], [[2, "Also on 2 screens"]]],
      ["Pricing · /pricing", [2], [[2, "Also on 1 other screen and in the design system"]]],
      ["About · /about", [2, 1], [[2, "Also on 1 other screen and in the design system"]]],
    ]);
  });
});
