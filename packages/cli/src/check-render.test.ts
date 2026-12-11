// The sizes the check pass renders a step at (#444, master doc › E15 › RN-11 › Render: "the frames the step touched,
// in the states and sizes on the canvas"). The render itself, on a real browser and app, is in e2e/check-pass.spec.ts.
import { describe, expect, it } from "vitest";
import { checkViews, MAX_CHECK_VIEWS, overlayLine, screenUrl, stateUrl } from "./check-render.js";
import { parseViewStates } from "./edit-routes/request.js";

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

  it("renders the frame in its own state first, then its other states on the canvas at the same size (#444, RN-11 › Render: states)", () => {
    const views = checkViews({ width: 1280, height: 800 }, "/invoices", [], { state: "empty", states: ["error", "empty", "loading"] });
    expect(views).toEqual([
      { width: 1280, height: 800, state: "empty" },
      { width: 1280, height: 800, state: "error" },
      { width: 1280, height: 800, state: "loading" },
    ]);
  });

  it("matches a canvas frame on the run's route in another state, and takes the state from the route's parameter", () => {
    const canvas = [
      { route: "/invoices?__inspa_state=error", width: 1280, height: 800, theme: null, scheme: null },
      { route: "/invoices", width: 1280, height: 800, theme: null, scheme: null },
      { route: "/clients?__inspa_state=empty", width: 1280, height: 800, theme: null, scheme: null },
    ];
    // The run's own route carries its state; the same size in the app's own data and in `error` stay views of their own.
    expect(checkViews({ width: 1280, height: 800 }, "/invoices?__inspa_state=empty", canvas)).toEqual([
      { width: 1280, height: 800, state: "empty" },
      { width: 1280, height: 800, state: "error" },
      { width: 1280, height: 800 },
    ]);
  });

  it("leaves out pinned states with no recipe, and keeps states to the budget", () => {
    expect(checkViews({ width: 1280, height: 800 }, "/", [], { state: "pin-new-invoice", states: ["pin-wizard-2"] })).toEqual([{ width: 1280, height: 800 }]);
    expect(checkViews(undefined, "/?__inspa_state=pin-x")).toEqual([{ width: 1280, height: 800 }]);
    const many = checkViews({ width: 1280, height: 800 }, "/", [{ route: "/", width: 390, height: 844, theme: null, scheme: null }], {
      states: ["a", "b", "c", "d"],
    });
    expect(many).toHaveLength(MAX_CHECK_VIEWS);
    expect(many.map((v) => v.state ?? null)).toEqual([null, "a", "b", "c"]);
  });

  it("renders a pinned state the request names with its recipe, in the order the request gives (FR-10)", () => {
    const wizard = { route: "/invoices?tab=draft", state: "empty", steps: [] };
    const own = { route: "/invoices", state: null, steps: [] };
    const pins = new Map([
      ["pin-wizard-2", wizard],
      ["pin-own", own],
    ]);
    expect(checkViews({ width: 1280, height: 800 }, "/invoices", [], { states: ["error", "pin-wizard-2", "pin-gone"], pins })).toEqual([
      { width: 1280, height: 800 },
      { width: 1280, height: 800, state: "error" },
      { width: 1280, height: 800, state: "pin-wizard-2", recipe: wizard },
    ]);
    // The frame itself shows a pin: its first view is the pin.
    expect(checkViews({ width: 390, height: 844 }, "/invoices", [], { state: "pin-own", pins })).toEqual([
      { width: 390, height: 844, state: "pin-own", recipe: own },
    ]);
    // A pin on a canvas frame's route parameter is never put on a URL.
    expect(checkViews(undefined, "/?__inspa_state=pin-own", [], { pins })).toEqual([{ width: 1280, height: 800 }]);
  });

  it("puts the state on the page's URL, or takes it off for the app's own data", () => {
    expect(stateUrl("http://127.0.0.1:5173/invoices?x=1", "empty")).toBe("http://127.0.0.1:5173/invoices?x=1&__inspa_state=empty");
    expect(stateUrl("http://127.0.0.1:5173/invoices?__inspa_state=empty", "error")).toBe("http://127.0.0.1:5173/invoices?__inspa_state=error");
    expect(stateUrl("http://127.0.0.1:5173/invoices?__inspa_state=empty", null)).toBe("http://127.0.0.1:5173/invoices");
    expect(stateUrl("http://127.0.0.1:5173/invoices", undefined)).toBe("http://127.0.0.1:5173/invoices");
  });
});

describe("parseViewStates", () => {
  it("keeps states and pins from the request's view, drops bad ids, repeats and the frame's own state", () => {
    expect(parseViewStates({ width: 1280, height: 800 })).toBeUndefined();
    expect(parseViewStates({ state: "empty", states: ["error", "empty", "pin-x", "Bad!", 3, "error", "loading"] })).toEqual({
      state: "empty",
      states: ["error", "pin-x", "loading"],
    });
    expect(parseViewStates({ state: "pin-x", states: "error" })).toEqual({ state: "pin-x" });
    expect(parseViewStates({ state: "Pin X!", states: "error" })).toBeUndefined();
    expect(parseViewStates({ states: ["a", "b", "c", "d", "e", "f"] })).toEqual({ states: ["a", "b", "c", "d"] });
  });

  it("keeps the routes Used on names: same-origin paths only, once each, at most 3 (IN-11)", () => {
    expect(parseViewStates({ usedOn: ["/clients", "//evil.example/x", "https://evil.example/", "/\\evil", "clients", 3, "/clients", "/a", "/b"] })).toEqual({
      usedOn: ["/clients", "/a", "/b"],
    });
    expect(parseViewStates({ usedOn: ["//evil.example"] })).toBeUndefined();
  });
});

describe("checkViews: screens Used on names (#444, RN-11 › Render: 'plus any screen Used on (IN-11) names')", () => {
  const canvas = [
    { route: "/clients", width: 390, height: 844, theme: null, scheme: "dark" as const },
    { route: "/invoices", width: 390, height: 844, theme: null, scheme: null },
    { route: "/clients", width: 1280, height: 800, theme: null, scheme: null },
  ];

  it("renders each other screen once, as its newest canvas frame shows it, else at the run's frame size; never the run's own route", () => {
    expect(checkViews({ width: 1440, height: 900 }, "/invoices", [], { usedOn: ["/clients", "/invoices/", "/settings?tab=2", "/clients/"] })).toEqual([
      { width: 1440, height: 900 },
      { width: 1440, height: 900, route: "/clients" },
      { width: 1440, height: 900, route: "/settings?tab=2" },
    ]);
    expect(checkViews({ width: 1280, height: 800 }, "/invoices", canvas, { usedOn: ["/clients"] })[1]).toEqual({
      width: 390,
      height: 844,
      scheme: "dark",
      route: "/clients",
    });
  });

  it("takes a Used on screen's state from its route, and the same size on two routes stays two views", () => {
    expect(checkViews({ width: 1280, height: 800 }, "/", [], { usedOn: ["/clients?__inspa_state=empty", "/team"] })).toEqual([
      { width: 1280, height: 800 },
      { width: 1280, height: 800, route: "/clients", state: "empty" },
      { width: 1280, height: 800, route: "/team" },
    ]);
  });

  it("keeps two slots for Used on before the frame's other states and sizes, within the budget", () => {
    const views = checkViews({ width: 1280, height: 800 }, "/invoices", canvas, {
      state: "empty",
      states: ["error", "loading"],
      usedOn: ["/clients", "/team", "/settings"],
    });
    expect(views).toHaveLength(MAX_CHECK_VIEWS);
    expect(views.map((v) => [v.route ?? "own", v.state ?? null])).toEqual([
      ["own", "empty"],
      ["/clients", null],
      ["/team", null],
      ["own", "error"],
    ]);
    // With no other states or sizes, the third Used on screen gets the last slot.
    expect(checkViews({ width: 1280, height: 800 }, "/invoices", [], { usedOn: ["/clients", "/team", "/settings"] }).map((v) => v.route ?? "own")).toEqual([
      "own",
      "/clients",
      "/team",
      "/settings",
    ]);
  });

  it("opens a Used on screen on the app's own origin only", () => {
    expect(screenUrl("http://127.0.0.1:5173/invoices?x=1", "/clients?tab=2")).toBe("http://127.0.0.1:5173/clients?tab=2");
    expect(screenUrl("http://127.0.0.1:5173/invoices", "//evil.example/x")).toBe("http://127.0.0.1:5173/invoices");
  });
});

describe("overlayLine (#1143, QH-1)", () => {
  it("is the error overlay's first line, one line and at most 200 characters", () => {
    expect(overlayLine("\n  [plugin:vite:react-babel] Unexpected token (3:4)\n  src/App.tsx\n")).toBe("[plugin:vite:react-babel] Unexpected token (3:4)");
    expect(overlayLine("x".repeat(300))).toHaveLength(200);
    expect(overlayLine("   ")).toBe("the error overlay is showing");
  });
});
