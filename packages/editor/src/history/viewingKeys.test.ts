import { describe, expect, it } from "vitest";
import { escEndsViewing, type ViewingEscState } from "./viewingKeys.js";

const viewing: ViewingEscState = { viewing: { n: 3, at: "13:30" }, sheet: null, popover: null, toolSheet: null, surfaceOpen: false };
const on = (tagName: string, isContentEditable = false) => ({ tagName, isContentEditable }) as unknown as EventTarget;

describe("Esc while viewing a History step (SF-6)", () => {
  it("means Back to now when the banner is the top layer", () => {
    expect(escEndsViewing("Escape", viewing, null)).toBe(true);
    expect(escEndsViewing("Escape", viewing, on("BUTTON"))).toBe(true);
    expect(escEndsViewing("Escape", viewing, on("DIV"))).toBe(true);
  });

  it("does nothing when not viewing, or for another key", () => {
    expect(escEndsViewing("Escape", { ...viewing, viewing: null }, null)).toBe(false);
    expect(escEndsViewing("Enter", viewing, null)).toBe(false);
    expect(escEndsViewing("Esc", viewing, null)).toBe(false);
  });

  it("leaves Esc to whatever is above the banner: a sheet, popover, tool sheet or menu closes first", () => {
    expect(escEndsViewing("Escape", { ...viewing, sheet: "history" }, null)).toBe(false);
    expect(escEndsViewing("Escape", { ...viewing, popover: "share" }, null)).toBe(false);
    expect(escEndsViewing("Escape", { ...viewing, toolSheet: { kind: "export" } }, null)).toBe(false);
    expect(escEndsViewing("Escape", { ...viewing, surfaceOpen: true }, null)).toBe(false);
  });

  it("leaves Esc to a text field you are typing in", () => {
    expect(escEndsViewing("Escape", viewing, on("INPUT"))).toBe(false);
    expect(escEndsViewing("Escape", viewing, on("TEXTAREA"))).toBe(false);
    expect(escEndsViewing("Escape", viewing, on("DIV", true))).toBe(false);
  });
});
