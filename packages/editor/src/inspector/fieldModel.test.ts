// IN-13 Field's logic (#547, master doc › E09 Inspector): stepping token to token, ⇧ by 10 px, scrubbing, typed-name
// completion, off-token and Mixed; and the scope chip's prefixes on writes (IN-3).
import { describe, expect, it } from "vitest";
import {
  completeToken,
  cssValue,
  displayValue,
  fieldText,
  fieldValueFrom,
  isMixed,
  isOffToken,
  MIXED,
  nearestToken,
  parseLength,
  parseTyped,
  pxOf,
  resolvedText,
  tokenLabel,
  scaleOf,
  scrubValue,
  sharedValue,
  stepValue,
  type FieldValue,
  type Token,
} from "./fieldModel.js";
import { namedBreakpoints, sizeAt } from "./scope.js";
import { cssScope, flattens, scopedClasses, sizePrefix } from "./write.js";

const SPACE: Token[] = [
  { name: "space-3", value: "0.75rem" },
  { name: "space-1", value: "0.25rem" },
  { name: "space-2", value: "0.5rem" },
  { name: "space-4", value: "1rem" },
];
const tok = (name: string) => ({ token: scaleOf(SPACE).find((t) => t.name === name)! });

describe("field values", () => {
  it("reads lengths in px", () => {
    expect(parseLength("13px")).toBe(13);
    expect(parseLength("0.5rem")).toBe(8);
    expect(parseLength("0")).toBe(0);
    expect(parseLength("auto")).toBeNull();
  });

  it("orders a scale by size", () => {
    expect(scaleOf(SPACE).map((t) => [t.name, t.px])).toEqual([
      ["space-1", 4],
      ["space-2", 8],
      ["space-3", 12],
      ["space-4", 16],
    ]);
  });

  it("shows a token's name, a raw value, or Mixed", () => {
    expect(fieldText(tok("space-2"))).toBe("space-2");
    expect(fieldText({ raw: "13px" })).toBe("13px");
    expect(fieldText(MIXED)).toBe("Mixed");
    expect(cssValue(tok("space-2"))).toBe("0.5rem");
    expect(cssValue(MIXED)).toBeNull();
  });
});

describe("stepping", () => {
  it("steps token to token and holds at the ends", () => {
    expect(fieldText(stepValue(tok("space-2"), SPACE, 1))).toBe("space-3");
    expect(fieldText(stepValue(tok("space-2"), SPACE, -1))).toBe("space-1");
    expect(fieldText(stepValue(tok("space-4"), SPACE, 1))).toBe("space-4");
    expect(fieldText(stepValue(tok("space-1"), SPACE, -1))).toBe("space-1");
  });

  it("steps a raw value to the first token past it", () => {
    expect(fieldText(stepValue({ raw: "9px" }, SPACE, 1))).toBe("space-3");
    expect(fieldText(stepValue({ raw: "9px" }, SPACE, -1))).toBe("space-2");
    expect(fieldText(stepValue({ raw: "40px" }, SPACE, 1))).toBe("40px");
  });

  it("⇧ steps by 10 px, and with no scale ↑ ↓ step by 1 px", () => {
    expect(stepValue(tok("space-2"), SPACE, 1, true)).toEqual({ raw: "18px" });
    expect(stepValue({ raw: "13px" }, [], -1)).toEqual({ raw: "12px" });
    expect(stepValue({ raw: "13px" }, [], 1, true)).toEqual({ raw: "23px" });
  });

  it("from Mixed, starts at an end of the scale", () => {
    expect(fieldText(stepValue(MIXED, SPACE, 1))).toBe("space-1");
    expect(fieldText(stepValue(MIXED, SPACE, -1))).toBe("space-4");
  });

  it("scrubs 1 px for every 2 px of drag, 10 with ⇧", () => {
    expect(scrubValue(8, 10)).toEqual({ raw: "13px" });
    expect(scrubValue(8, -5)).toEqual({ raw: "6px" });
    expect(scrubValue(8, 4, true)).toEqual({ raw: "28px" });
  });
});

describe("tokens", () => {
  it("completes a typed name", () => {
    expect(completeToken("space-", SPACE)?.name).toBe("space-3");
    expect(completeToken("SPACE-4", SPACE)?.name).toBe("space-4");
    expect(completeToken("-2", SPACE)?.name).toBe("space-2");
    expect(completeToken("", SPACE)).toBeNull();
  });

  it("reads typed text as a token or a raw value", () => {
    expect(parseTyped("space-2", SPACE)).toEqual({ token: SPACE[2] });
    expect(parseTyped("13", SPACE)).toEqual({ raw: "13px" });
    expect(parseTyped("1.5rem", SPACE)).toEqual({ raw: "1.5rem" });
  });

  it("flags a raw value off-token on a field that has tokens, and finds the nearest", () => {
    expect(isOffToken({ raw: "13px" }, SPACE)).toBe(true);
    expect(isOffToken({ raw: "13px" }, [])).toBe(false);
    expect(isOffToken(tok("space-2"), SPACE)).toBe(false);
    // Zero, transparent and keywords say "nothing here": no warning (the board's "Y 0").
    for (const raw of ["0px", "0", "transparent", "rgba(0, 0, 0, 0)", "none", "auto", "normal"]) expect(isOffToken({ raw }, SPACE)).toBe(false);
    expect(nearestToken(13, scaleOf(SPACE))?.name).toBe("space-3");
    expect(nearestToken(10, scaleOf(SPACE))?.name).toBe("space-2");
  });
});

// T-INS-01 (master doc › V3-07 Inspector › Value resolution): var(--x) is the token named x, an unknown variable shows
// its name and computed value, a raw value with a near token says which; nothing displays a `--` name or `var(`.
// The board's example token is `text-lg` for var(--font-size-lg); this project's tokens are named by their variable
// (`/api/tokens` lists `--font-size-lg`), so the token is `--font-size-lg`, shown as `font-size-lg`.
describe("T-INS-01 value resolution", () => {
  const TYPE: Token[] = [
    { name: "--font-size-sm", value: "14px" },
    { name: "--font-size-lg", value: "17px" },
  ];
  const SPACING: Token[] = [
    { name: "--space-2", value: "8px" },
    { name: "--space-3", value: "12px" },
    { name: "--space-4", value: "16px" },
  ];

  it("resolves var(--x) to the token named x", () => {
    const v = fieldValueFrom("var(--font-size-lg)", TYPE);
    expect(v).toEqual({ token: TYPE[1] });
    expect(displayValue(v)).toBe("font-size-lg");
  });

  it("keeps an unknown variable as its name and computed value", () => {
    const v = fieldValueFrom("var(--unknown)", TYPE, "17px");
    expect(v).toEqual({ variable: "unknown", computed: "17px" });
    expect(displayValue(v)).toBe("unknown");
    expect(resolvedText(v)).toBe("17");
  });

  it("names the nearest token for an off-token raw value", () => {
    const v = fieldValueFrom("13px", SPACING);
    expect(v).toMatchObject({ raw: "13px" });
    expect(!isMixed(v) && "raw" in v ? v.suggestion?.name : null).toBe("--space-3");
    expect(displayValue(v)).toBe("13px");
  });

  it("a computed value that is a token's value is that token", () => {
    expect(fieldValueFrom("12px", SPACING)).toEqual({ token: SPACING[1] });
    expect(resolvedText(fieldValueFrom("12px", SPACING))).toBe("12");
  });

  it("never displays a -- name or var( for any of them", () => {
    const all: FieldValue[] = [fieldValueFrom("var(--font-size-lg)", TYPE), fieldValueFrom("var(--unknown)", TYPE, "17px"), fieldValueFrom("13px", SPACING)];
    for (const v of all) {
      expect(displayValue(v).startsWith("--")).toBe(false);
      expect(displayValue(v)).not.toContain("var(");
    }
    expect(displayValue(MIXED)).toBe("Mixed");
    expect(tokenLabel("--color-danger-bg")).toBe("color-danger-bg");
  });

  it("previews and sizes a variable by its computed value", () => {
    expect(cssValue({ variable: "unknown", computed: "17px" })).toBe("17px");
    expect(pxOf({ variable: "unknown", computed: "17px" })).toBe(17);
  });
});

describe("several things (IN-15)", () => {
  it("shares a value they all have, and is Mixed otherwise", () => {
    expect(sharedValue([tok("space-2"), tok("space-2")])).toEqual(tok("space-2"));
    expect(sharedValue([tok("space-2"), { raw: "13px" }])).toBe(MIXED);
    expect(sharedValue([{ raw: "13px" }, { raw: "13px" }])).toEqual({ raw: "13px" });
    expect(sharedValue([])).toBe(MIXED);
  });
});

describe("writes honour the scope chip (IN-3)", () => {
  const bps = namedBreakpoints([]);
  const md = sizeAt(900, bps);
  const base = sizeAt(400, bps);

  it("prefixes Tailwind classes with the size", () => {
    expect(scopedClasses("px-3", { size: "up", theme: "only" }, md, "light")).toEqual(["md:px-3"]);
    expect(scopedClasses("px-3", { size: "only", theme: "only" }, md, "light")).toEqual(["md:max-lg:px-3"]);
    expect(scopedClasses("px-3", { size: "all", theme: "only" }, md, "light")).toEqual(["px-3"]);
    expect(scopedClasses("px-3", { size: "only", theme: "only" }, base, "light")).toEqual(["max-sm:px-3"]);
    expect(sizePrefix({ size: "up", theme: "only" }, md)).toBe("md:");
  });

  it("adds dark: for a dark frame, and both variants for Light and dark", () => {
    expect(scopedClasses("bg-danger", { size: "up", theme: "only" }, md, "dark")).toEqual(["md:dark:bg-danger"]);
    expect(scopedClasses("bg-danger", { size: "all", theme: "both" }, md, "light")).toEqual(["bg-danger", "dark:bg-danger"]);
  });

  it("gives CSS a media query", () => {
    expect(cssScope({ size: "up", theme: "only" }, md, "light")).toEqual({ media: "(min-width: 768px)", themes: ["light"] });
    expect(cssScope({ size: "only", theme: "both" }, md, "light")).toEqual({
      media: "(min-width: 768px) and (max-width: 1023px)",
      themes: ["light", "dark"],
    });
    expect(cssScope({ size: "only", theme: "only" }, base, "dark")).toEqual({ media: "(max-width: 639px)", themes: ["dark"] });
    expect(cssScope({ size: "all", theme: "only" }, md, "light").media).toBeNull();
  });

  it("never flattens a per-size value without asking", () => {
    const all = { size: "all", theme: "only" } as const;
    expect(flattens(["px-2", "md:px-4"], "px-", all)).toBe(true);
    expect(flattens(["px-2", "dark:px-4"], "px-", all)).toBe(false);
    expect(flattens(["px-2", "md:px-4"], "px-", { size: "up", theme: "only" })).toBe(false);
    expect(flattens(["py-2", "md:py-4"], "px-", all)).toBe(false);
  });
});
