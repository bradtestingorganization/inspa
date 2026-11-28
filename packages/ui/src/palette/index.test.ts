import { describe, expect, it, vi } from "vitest";
import type { CatalogComponent } from "../components.js";
import type { LayerNode } from "../protocol.js";
import { VIEWPORTS } from "../viewport.js";
import { type AppCommandContext, appCommands } from "./index.js";

const noop = () => {};

function ctx(over: Partial<AppCommandContext> = {}): AppCommandContext {
  return {
    leftTabs: [{ id: "layers", label: "Layers", show: noop }],
    rightTabs: [{ id: "design", label: "Design", show: noop }],
    canUndo: true,
    canRedo: false,
    pending: false,
    undoing: false,
    historyBusy: false,
    undo: noop,
    redo: noop,
    session: null,
    gotoStep: noop,
    peekReason: null,
    peek: noop,
    viewports: VIEWPORTS.filter((v) => v.width),
    singleCanvas: true,
    setViewport: noop,
    hasApp: true,
    auditOpen: false,
    toggleAudit: noop,
    canReplaceText: true,
    openReplaceText: noop,
    openContrast: noop,
    stressModes: [],
    toggleStress: noop,
    canSwap: false,
    openSwap: noop,
    canReplaceImage: false,
    openReplaceImage: noop,
    revertCommand: { id: "revert-element", title: "Reset to session start", run: noop },
    settingsCommand: { id: "settings", title: "Settings", run: noop },
    iconSwapCommand: { id: "swap-icon", title: "Swap icon", run: noop },
    canExport: true,
    hasSelection: true,
    openExport: noop,
    compareOn: false,
    compareBlocked: false,
    toggleCompare: noop,
    mockOverlayOn: false,
    canMockOverlay: true,
    toggleMockOverlay: noop,
    zoomStep: noop,
    zoomReset: noop,
    canSubmit: false,
    send: noop,
    recipes: [{ name: "Tighten", prompt: "less padding" }],
    pickRecipe: noop,
    findLayer: noop,
    clearSelection: noop,
    canTreeNav: true,
    treeNav: noop,
    createComponentLabel: "<Card>",
    canCreateComponent: true,
    openCreateComponent: noop,
    multiCount: 0,
    canStructureEdit: true,
    structure: noop,
    wrapReason: "Shift-click 2 or more siblings to wrap them",
    wrap: noop,
    unwrapReason: null,
    unwrap: noop,
    detachReason: null,
    detach: noop,
    canTidy: false,
    tidyReason: null,
    tidy: noop,
    matchingAgain: false,
    selectMatching: noop,
    copyStyle: noop,
    styleClipSource: null,
    pasteStyle: noop,
    selectionHidden: false,
    toggleHidden: noop,
    notesEnabled: true,
    noteToolActive: false,
    noteToolAvailable: true,
    toggleNoteTool: noop,
    eyedropperOn: false,
    canDraw: true,
    drawOn: false,
    toggleDraw: noop,
    toggleEyedropper: noop,
    canHandOff: false,
    handOff: noop,
    catalog: [{ name: "Card", file: "src/Card.tsx", line: 1, folder: "src", shared: true } as CatalogComponent],
    openComponent: noop,
    pageItems: [{ route: "/", label: "/", dynamic: false, origin: "app" }],
    currentRoute: "/",
    routesEnabled: true,
    canBack: false,
    canForward: false,
    openRoute: noop,
    showPages: noop,
    back: noop,
    forward: noop,
    openCheatsheet: noop,
    findLayers: null,
    selectNode: noop,
    findTokens: null,
    showToken: noop,
    showDesignCheck: noop,
    openComponentInstance: null,
    goUp: null,
    ...over,
  };
}

const byId = (c: AppCommandContext, id: string) => appCommands(c).find((x) => x.id === id);

describe("palette registry (#527)", () => {
  it("lists every source's commands in palette order, with unique ids", () => {
    const ids = appCommands(ctx()).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const groups = appCommands(ctx()).map((c) => c.group);
    expect(groups[0]).toBe("Left panel");
    expect(groups.at(-1)).toBe("Help");
    // Spot-check the order the palette used before the split.
    const order = ["tab-layers", "tab-design", "undo", "redo", "viewport-desktop", "audit", "replace-text", "contrast-matrix", "swap-component", "detach-instance", "replace-image", "revert-element", "settings", "swap-icon", "export-selection", "viewport-fit", "compare-main", "mock-overlay", "zoom-in", "send", "recipe-Tighten", "find-layer", "select-parent", "create-component", "duplicate", "wrap", "unwrap", "tidy-up", "select-matching", "paste-style", "note", "eyedropper", "draw", "handoff", "component-src/Card.tsx#Card", "route-back", "cheatsheet"];
    const at = order.map((id) => ids.indexOf(id));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("derives titles and disabled states from the context", () => {
    expect(byId(ctx(), "undo")!.disabled).toBe(false);
    expect(byId(ctx({ pending: true }), "undo")!.disabled).toBe(true);
    expect(byId(ctx({ multiCount: 3 }), "duplicate")!.title).toBe("Duplicate 3 elements");
    expect(byId(ctx(), "wrap")).toMatchObject({ disabled: true, reason: "Shift-click 2 or more siblings to wrap them" });
    expect(byId(ctx({ tidyReason: "Shift-click 2 or more siblings to tidy them up" }), "tidy-up")).toMatchObject({ disabled: true, reason: "Shift-click 2 or more siblings to tidy them up", shortcut: "tidy-up" });
    expect(byId(ctx({ canTidy: true }), "tidy-up")!.disabled).toBe(false);
    expect(byId(ctx({ styleClipSource: "<Button>" }), "paste-style")).toMatchObject({ title: "Paste style from <Button>", disabled: false });
    expect(byId(ctx({ notesEnabled: false }), "note")).toBeUndefined();
    expect(byId(ctx({ canTreeNav: false }), "select-child")).toMatchObject({ disabled: true, reason: "Select an element" });
    // Hide / show (#496)
    expect(byId(ctx(), "toggle-hidden")).toMatchObject({ title: "Hide the selection", shortcut: "toggle-hidden", disabled: false });
    expect(byId(ctx({ selectionHidden: true }), "toggle-hidden")!.title).toBe("Show the selection");
    expect(byId(ctx({ hasSelection: false }), "toggle-hidden")).toMatchObject({ disabled: true, reason: "Select an element" });
    // Detach instance (#495)
    expect(byId(ctx(), "detach-instance")).toMatchObject({ title: "Detach instance", disabled: false });
    expect(byId(ctx({ detachReason: "Select a component instance" }), "detach-instance")).toMatchObject({ disabled: true, reason: "Select a component instance" });
  });

  it("runs the context's callbacks", () => {
    const gotoStep = vi.fn();
    const treeNav = vi.fn();
    const session = { id: "s", name: "s", cur: 1, steps: [{ n: 0, kind: "start" }, { n: 1, kind: "edit", prompt: "red" }] } as unknown as AppCommandContext["session"];
    const cmds = appCommands(ctx({ session, gotoStep, treeNav }));
    cmds.find((c) => c.id === "step-0")!.run();
    expect(gotoStep).toHaveBeenCalledWith(0);
    expect(cmds.find((c) => c.id === "step-1")!.disabled).toBe(true);
    cmds.find((c) => c.id === "select-parent")!.run();
    expect(treeNav).toHaveBeenCalledWith("parent");
  });
});

describe("Find rows for the omnibar (#1357)", () => {
  const node = (id: string, label: string, src: string, children: LayerNode[] = []): LayerNode => ({ id, kind: "element", label, component: "", tag: "div", src, children });

  it("flags screens and components as Find rows, and recipes as recent", () => {
    expect(byId(ctx(), "route-app-/")).toMatchObject({ section: "find", kind: "screen" });
    expect(byId(ctx(), "route-back")!.section).toBeUndefined();
    expect(byId(ctx(), "component-src/Card.tsx#Card")).toMatchObject({ section: "find", kind: "component", detail: "src/Card.tsx" });
    expect(byId(ctx(), "recipe-Tighten")!.section).toBe("recent");
    expect(byId(ctx(), "undo")!.section).toBeUndefined();
  });

  it("lists every layer of the page, depth first, with where it is written; running one selects it", () => {
    const selectNode = vi.fn();
    const findLayers = [node("a", "App", "src/App.tsx:5:3", [node("b", 'h1 "Invoices"', "src/billing/InvoicesPage.tsx:12:7")]), { ...node("c", "Footer", "src/Footer.tsx:3:1"), usage: "src/App.tsx:9:5", text: "Made by Acme" }];
    const cmds = appCommands(ctx({ findLayers, selectNode })).filter((c) => c.kind === "layer");
    expect(cmds.map((c) => [c.id, c.title, c.detail])).toEqual([
      ["layer-a", "App", "App.tsx:5"],
      ["layer-b", 'h1 "Invoices"', "InvoicesPage.tsx:12"],
      ["layer-c", 'Footer "Made by Acme"', "App.tsx:9"],
    ]);
    expect(cmds.every((c) => c.section === "find" && c.group === "Layers")).toBe(true);
    expect(cmds[2]!.keywords).toContain("Made by Acme");
    cmds[1]!.run();
    expect(selectNode).toHaveBeenCalledWith("b");
    // Closed (null): nothing is built.
    expect(appCommands(ctx()).some((c) => c.kind === "layer" || c.kind === "token")).toBe(false);
  });

  it("lists the tokens with their values; running one shows it in the Tokens list", () => {
    const showToken = vi.fn();
    const cmds = appCommands(ctx({ findTokens: [{ name: "--space-2", value: "8px", file: "src/tokens.css" }], showToken })).filter((c) => c.kind === "token");
    expect(cmds).toHaveLength(1);
    expect(cmds[0]).toMatchObject({ id: "token---space-2", title: "--space-2", detail: "8px", section: "find", group: "Tokens" });
    cmds[0]!.run();
    expect(showToken).toHaveBeenCalledWith("--space-2");
  });
});

describe("draw command (#734)", () => {
  it("toggles the Draw tool, shortcut D, disabled without an app", () => {
    expect(byId(ctx(), "draw")).toMatchObject({ shortcut: "draw", disabled: false, title: expect.stringMatching(/^Draw on the page/) });
    expect(byId(ctx({ drawOn: true }), "draw")?.title).toBe("Stop drawing");
    expect(byId(ctx({ canDraw: false }), "draw")?.disabled).toBe(true);
  });
});

describe("the wheel's Check and Open as omnibar rows (#1360)", () => {
  const byId = (over: Partial<AppCommandContext>, id: string) => appCommands(ctx(over)).find((c) => c.id === id)!;

  it("every slice is reachable from the keyboard: Check has a row of its own", () => {
    const showDesignCheck = vi.fn();
    const check = byId({ showDesignCheck }, "design-check");
    expect(check.title).toBe("Show the design check");
    expect(check.disabled).toBe(false);
    check.run();
    expect(showDesignCheck).toHaveBeenCalledTimes(1);
    expect(byId({ showDesignCheck: null }, "design-check").disabled).toBe(true);
  });

  it("Open goes into a component instance, or up to the canvas; each is disabled when it doesn't apply", () => {
    const openComponentInstance = vi.fn();
    const goUp = vi.fn();
    expect(byId({}, "open-instance")).toMatchObject({ disabled: true, reason: "Select a component instance" });
    expect(byId({}, "go-up").disabled).toBe(true);
    const into = byId({ openComponentInstance }, "open-instance");
    expect(into.disabled).toBe(false);
    into.run();
    byId({ goUp }, "go-up").run();
    expect(openComponentInstance).toHaveBeenCalledTimes(1);
    expect(goUp).toHaveBeenCalledTimes(1);
  });
});
