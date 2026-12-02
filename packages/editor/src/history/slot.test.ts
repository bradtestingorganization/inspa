// V3-10 T-HI-02 & V3-07 T-INS-12: right-slot tenant state machine (inspect | run | history | null).
import { describe, expect, it } from "vitest";
import { activeTenant, slotWidthFor } from "./slot.js";

describe("T-HI-02 & T-INS-12: right-slot tenant coordination", () => {
  it("picks null when nothing is selected and neither Run nor History is open", () => {
    expect(activeTenant({ historyOpen: false, runInspecting: null, hasSelection: false })).toBeNull();
  });

  it("inspect when selected; Run replaces it in place; Esc returns inspect with selection intact", () => {
    expect(activeTenant({ historyOpen: false, runInspecting: null, hasSelection: true })).toBe("inspect");
    expect(activeTenant({ historyOpen: false, runInspecting: "run-1", hasSelection: true })).toBe("run");
    expect(activeTenant({ historyOpen: false, runInspecting: null, hasSelection: true })).toBe("inspect");
  });

  it("History takes priority in the right slot and closing it restores Run or Inspector", () => {
    expect(activeTenant({ historyOpen: true, runInspecting: null, hasSelection: true })).toBe("history");
    expect(activeTenant({ historyOpen: false, runInspecting: null, hasSelection: true })).toBe("inspect");
    expect(activeTenant({ historyOpen: true, runInspecting: "run-1", hasSelection: true })).toBe("history");
    expect(activeTenant({ historyOpen: false, runInspecting: "run-1", hasSelection: true })).toBe("run");
  });

  it("uses 320 px width for History and keeps inspector width for inspect/run", () => {
    expect(slotWidthFor("history", 296)).toBe(320);
    expect(slotWidthFor("inspect", 296)).toBe(296);
    expect(slotWidthFor("inspect", 360)).toBe(360);
    expect(slotWidthFor("run", 296)).toBe(296);
  });
});
