import { describe, expect, it } from "vitest";
import { changes, expectOf, numberValue, propControls, selectValue, textValue, toggleValue } from "./instancePropsModel.js";
import type { CatalogProp } from "./components.js";

const declared: CatalogProp[] = [
  { name: "variant", type: `"primary" | "secondary"`, optional: true, values: ["primary", "secondary"], default: "primary" },
  { name: "disabled", type: "boolean", optional: true },
  { name: "label", type: "string", optional: false },
  { name: "count", type: "number", optional: true },
  { name: "tone", type: "ColorToken | string", optional: true },
  { name: "onClick", type: "() => void", optional: true },
  { name: "icon", type: "ReactNode", optional: true },
  { name: "children", type: "ReactNode", optional: true },
  { name: "className", type: "", optional: true, inherited: true },
];

describe("propControls (#212)", () => {
  it("maps prop types to controls and skips what a control can't set", () => {
    const cs = propControls(declared, []);
    expect(cs.map((c) => [c.name, c.kind])).toEqual([
      ["variant", "select"],
      ["disabled", "toggle"],
      ["label", "text"],
      ["count", "number"],
      ["tone", "text"],
    ]);
    expect(cs.find((c) => c.name === "tone")!.tokens).toBe(true);
    expect(cs.find((c) => c.name === "label")!.tokens).toBeUndefined();
  });

  it("uses the call site's values; code values are read-only; extra props follow", () => {
    const cs = propControls(declared, [
      { name: "variant", kind: "string", value: "secondary", line: 3 },
      { name: "label", kind: "expression", value: "t('save')", line: 3 },
      { name: "className", kind: "string", value: "wide", line: 3 },
    ]);
    expect(cs.find((c) => c.name === "variant")!.current!.value).toBe("secondary");
    expect(cs.find((c) => c.name === "label")!.kind).toBe("code");
    expect(cs[cs.length - 1]).toMatchObject({ name: "className", kind: "text", extra: true });
  });
});

describe("values from controls", () => {
  const [variant, disabled] = propControls(declared, []);
  it("select: '' removes (the default), else a string", () => {
    expect(selectValue("")).toEqual({ kind: "remove" });
    expect(selectValue("secondary")).toEqual({ kind: "string", value: "secondary" });
  });
  it("toggle: the default removes, otherwise a boolean", () => {
    expect(toggleValue(disabled!, true)).toEqual({ kind: "boolean", value: true });
    expect(toggleValue(disabled!, false)).toEqual({ kind: "remove" });
  });
  it("text and number", () => {
    expect(textValue("")).toEqual({ kind: "remove" });
    expect(textValue("Hi")).toEqual({ kind: "string", value: "Hi" });
    expect(numberValue("3")).toEqual({ kind: "number", value: 3 });
    expect(numberValue("x")).toBeNull();
  });
  it("expect and changes", () => {
    expect(expectOf(variant!)).toBeNull();
    expect(changes(variant!, { kind: "remove" })).toBe(false);
    const [set] = propControls(declared, [{ name: "variant", kind: "string", value: "secondary", line: 1 }]);
    expect(expectOf(set!)).toBe("secondary");
    expect(changes(set!, { kind: "string", value: "secondary" })).toBe(false);
    expect(changes(set!, { kind: "string", value: "primary" })).toBe(true);
  });
});
