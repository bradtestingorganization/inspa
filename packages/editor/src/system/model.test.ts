import { describe, expect, it } from "vitest";
import { pickerHex } from "./model.js";

describe("pickerHex (TK-2 colour picker)", () => {
  it("takes six-digit hex as is, lower case", () => {
    expect(pickerHex("#2F4AC0")).toBe("#2f4ac0");
  });
  it("widens three-digit hex and drops alpha from eight-digit hex", () => {
    expect(pickerHex("#abc")).toBe("#aabbcc");
    expect(pickerHex("#2f4ac080")).toBe("#2f4ac0");
  });
  it("is null for values a native picker cannot hold", () => {
    expect(pickerHex("oklch(0.6 0.2 260)")).toBeNull();
    expect(pickerHex("var(--color-brand-600)")).toBeNull();
    expect(pickerHex("")).toBeNull();
  });
});
