import { describe, expect, it } from "vitest";
import { MIXED } from "./fieldModel.js";
import { hexForInput, isColour, tokenEditTarget, tokenEditValue } from "./tokenEdit.js";

const brand = { name: "--brand-500", value: "#2448d8", uses: 12 };

describe("tokenEditTarget (TK-2 Edit token vs Just this one)", () => {
  it("offers the field's token, named without dashes, in light with no mode", () => {
    const t = tokenEditTarget({ token: brand }, "light");
    expect(t).not.toBeNull();
    expect(t!.token.name).toBe("--brand-500");
    expect(t!.mode).toBeUndefined();
    expect(t!.label).toBe("Edit token brand-500");
    expect(t!.says).toBe("Changes brand-500 everywhere it is used (12 places).");
  });

  it("writes the dark mode when the scope chip is on dark", () => {
    const t = tokenEditTarget({ token: { name: "--brand-500", value: "#2448d8", uses: 1 } }, "dark");
    expect(t!.mode).toBe("dark");
    expect(t!.says).toBe("Changes brand-500 in dark mode everywhere it is used (1 place).");
  });

  it("offers nothing for a raw value, a plain CSS variable or Mixed", () => {
    expect(tokenEditTarget({ raw: "#fff" }, "light")).toBeNull();
    expect(tokenEditTarget({ variable: "x", computed: "1px" } as never, "light")).toBeNull();
    expect(tokenEditTarget(MIXED, "light")).toBeNull();
  });
});

describe("tokenEditValue", () => {
  it("takes a colour for a colour token and refuses the same value, junk and injection", () => {
    expect(tokenEditValue(" #ff0000 ", brand, true)).toBe("#ff0000");
    expect(tokenEditValue("oklch(0.6 0.2 260)", brand, true)).toBe("oklch(0.6 0.2 260)");
    expect(tokenEditValue("var(--blue-600)", brand, true)).toBe("var(--blue-600)");
    expect(tokenEditValue("#2448d8", brand, true)).toBeNull();
    expect(tokenEditValue("", brand, true)).toBeNull();
    expect(tokenEditValue("12px", brand, true)).toBeNull();
    expect(tokenEditValue("red; color: blue", brand, true)).toBeNull();
    expect(tokenEditValue("red}", brand, true)).toBeNull();
  });

  it("takes a length for a space token", () => {
    const space = { name: "--space-2", value: "8px", px: 8 };
    expect(tokenEditValue("10px", space, false)).toBe("10px");
    expect(tokenEditValue("0.75rem", space, false)).toBe("0.75rem");
    expect(tokenEditValue("calc(2 * 4px)", space, false)).toBe("calc(2 * 4px)");
    expect(tokenEditValue("8px", space, false)).toBeNull();
    expect(tokenEditValue("wide", space, false)).toBeNull();
  });
});

describe("isColour and hexForInput", () => {
  it("knows colours", () => {
    expect(isColour("#abc")).toBe(true);
    expect(isColour("rgb(1 2 3)")).toBe(true);
    expect(isColour("rebeccapurple")).toBe(true);
    expect(isColour("12px")).toBe(false);
  });
  it("gives a native colour input its #rrggbb", () => {
    expect(hexForInput("#ABC")).toBe("#aabbcc");
    expect(hexForInput("#2448D8")).toBe("#2448d8");
    expect(hexForInput("oklch(0.6 0.2 260)")).toBeNull();
  });
});
