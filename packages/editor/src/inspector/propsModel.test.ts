import { describe, expect, it } from "vitest";
import type { PropRow } from "./propsCommands.js";
import { applied, readOnly, shownValue, slotText, stepNumber, toggleShown } from "./propsModel.js";

const variant: PropRow = {
  name: "variant",
  kind: "select",
  type: '"primary" | "secondary"',
  values: ["primary", "secondary"],
  default: "primary",
  current: { name: "variant", kind: "string", value: "secondary", line: 32 },
};

describe("IN-5 Props rows", () => {
  it("is read-only for code, and for every row when the call site isn't known", () => {
    expect(readOnly(variant, "src/A.tsx:3:5")).toBe(false);
    expect(readOnly(variant, null)).toBe(true);
    expect(readOnly({ ...variant, kind: "code" }, "src/A.tsx:3:5")).toBe(true);
  });

  it("shows the call site's value, else the default", () => {
    expect(shownValue(variant)).toBe("secondary");
    const { current: _c, ...unset } = variant;
    expect(shownValue(unset)).toBe("primary");
    expect(shownValue({ name: "x", kind: "text", type: "string" })).toBe("");
  });

  it("reads a toggle from the call site, else the default", () => {
    const t: PropRow = { name: "disabled", kind: "toggle", type: "boolean", default: "false" };
    expect(toggleShown(t)).toBe(false);
    expect(toggleShown({ ...t, current: { name: "disabled", kind: "boolean", value: "true", line: 1 } })).toBe(true);
    expect(toggleShown({ ...t, default: "true" })).toBe(true);
  });

  it("counts a slot the way the board writes it", () => {
    expect(slotText(0)).toBe("Empty");
    expect(slotText(1)).toBe("1 child");
    expect(slotText(2)).toBe("2 children");
  });

  it("steps a number by one, by ten with ⇧, keeping its decimals", () => {
    expect(stepNumber("4", 1)).toBe("5");
    expect(stepNumber("4", -1, true)).toBe("-6");
    expect(stepNumber("", 1)).toBe("1");
    expect(stepNumber("abc", 1)).toBe("1");
    expect(stepNumber("0.5", 1)).toBe("1.5");
  });

  it("applies an input optimistically; an empty one unsets the row", () => {
    expect(applied(variant, { kind: "select", choice: "primary" }).current?.value).toBe("primary");
    expect(applied(variant, { kind: "select", choice: "" }).current).toBeUndefined();
    const t: PropRow = { name: "disabled", kind: "toggle", type: "boolean" };
    expect(applied(t, { kind: "toggle", on: true }).current).toMatchObject({ kind: "boolean", value: "true" });
    expect(applied({ name: "n", kind: "number", type: "number" }, { kind: "number", text: "3" }).current?.kind).toBe("number");
  });
});
