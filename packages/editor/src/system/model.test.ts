import { describe, expect, it } from "vitest";
import { aliasOf, newTokenName, pickerHex } from "./model.js";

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

describe("aliasOf and newTokenName (TK-2 add and alias)", () => {
  it("reads the token a bare var() points at", () => {
    expect(aliasOf("var(--color-brand-600)")).toBe("--color-brand-600");
    expect(aliasOf(" var( --x ) ")).toBe("--x");
    expect(aliasOf("var(--a, #fff)")).toBeNull();
    expect(aliasOf("#fff")).toBeNull();
  });
  it("makes a custom property from what was typed", () => {
    expect(newTokenName("brand-700")).toBe("--brand-700");
    expect(newTokenName("--color-brand-700")).toBe("--color-brand-700");
    expect(newTokenName("7up")).toBeNull();
    expect(newTokenName("a b")).toBeNull();
    expect(newTokenName("")).toBeNull();
  });
});
