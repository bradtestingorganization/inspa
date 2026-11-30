import { describe, expect, it } from "vitest";
import { textRefusal } from "./hostEdits.js";

describe("text refusals in the new editor (OV-9)", () => {
  it("says text rendered from data comes from data", () => {
    const msg = textRefusal({ reason: "untraced", expr: "formatAmount(inv.amountCents)", message: "Inspa can't find a literal for this text" });
    expect(msg).toMatch(/^This comes from data/);
    expect(msg).toContain("{formatAmount(inv.amountCents)}");
  });

  it("keeps the daemon's message for every other refusal", () => {
    expect(textRefusal({ reason: "ambiguous", message: "Written in two places" })).toBe("Written in two places");
    expect(textRefusal({ reason: "mixed", message: "Mixed text" })).toBe("Mixed text");
  });
});
