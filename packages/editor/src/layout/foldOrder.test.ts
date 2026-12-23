// T-TH-03 (master doc › Canvas screens › V3-12 › Window sizes): from 1024 to 1279 one side panel at a time. Opening the
// inspector folds the rail panel back into the rail and remembers it; closing the inspector restores it; opening a rail
// panel folds the inspector. Wider windows never fold.
import { describe, expect, it } from "vitest";
import { CLEAR_FOLD, foldStep, type FoldState } from "./foldOrder.js";

const panelOpen: FoldState = { ...CLEAR_FOLD, panel: "screens" };

describe("T-TH-03: the fold order at 1024 to 1279", () => {
  it("opening the inspector folds the rail panel and remembers it", () => {
    const s = foldStep("md", panelOpen, { type: "inspector", open: true });
    expect(s).toEqual({ panel: null, folded: "screens", inspector: true, inspectorFolded: false });
  });

  it("closing the inspector brings the remembered panel back", () => {
    const folded = foldStep("md", panelOpen, { type: "inspector", open: true });
    expect(foldStep("md", folded, { type: "inspector", open: false })).toEqual({ ...CLEAR_FOLD, panel: "screens" });
  });

  it("opening a rail panel folds the inspector; closing the panel brings it back", () => {
    const insp: FoldState = { ...CLEAR_FOLD, inspector: true };
    const s = foldStep("md", insp, { type: "panel", open: "library" });
    expect(s).toEqual({ panel: "library", folded: null, inspector: true, inspectorFolded: true });
    expect(foldStep("md", s, { type: "panel", open: null })).toEqual(insp);
  });

  it("a panel the person opens while one is folded replaces the memory (nothing else comes back later)", () => {
    const folded = foldStep("md", panelOpen, { type: "inspector", open: true });
    const s = foldStep("md", folded, { type: "panel", open: "library" });
    expect(s).toMatchObject({ panel: "library", folded: null, inspectorFolded: true });
    // Closing that panel (\) leaves nothing to restore.
    const closed = foldStep("md", s, { type: "panel", open: null });
    expect(foldStep("md", closed, { type: "inspector", open: false })).toEqual(CLEAR_FOLD);
  });

  it("widening the window past 1279 brings a folded panel back beside the inspector", () => {
    const folded = foldStep("md", panelOpen, { type: "inspector", open: true });
    expect(foldStep("lg", folded, { type: "size" })).toEqual({ panel: "screens", folded: null, inspector: true, inspectorFolded: false });
  });

  it("narrowing to md with both open folds the rail panel", () => {
    const both: FoldState = { ...CLEAR_FOLD, panel: "library", inspector: true };
    expect(foldStep("md", both, { type: "size" })).toEqual({ panel: null, folded: "library", inspector: true, inspectorFolded: false });
  });
});

describe("T-TH-03: wider windows never fold", () => {
  it("at lg and xl both stay open", () => {
    for (const size of ["lg", "xl"] as const) {
      const s = foldStep(size, panelOpen, { type: "inspector", open: true });
      expect(s, size).toEqual({ panel: "screens", folded: null, inspector: true, inspectorFolded: false });
      expect(foldStep(size, { ...CLEAR_FOLD, inspector: true }, { type: "panel", open: "library" }).inspectorFolded, size).toBe(false);
    }
  });
});
