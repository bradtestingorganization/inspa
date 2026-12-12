import { describe, expect, it } from "vitest";
import {
  formatColourLike,
  formatNewColourLike,
  isPickerColour,
} from "./colour-notation.js";

describe("formatColourLike (TK-5)", () => {
  it("writes a picker hex as oklch with the same precision", () => {
    expect(formatColourLike("oklch(0.62 0.19 259)", "#ff0000")).toBe(
      "oklch(0.63 0.26 29)",
    );
    // Tailwind v4's palette precision: three decimals on every channel.
    expect(formatColourLike("oklch(0.637 0.237 25.331)", "#3b82f6")).toBe(
      "oklch(0.623 0.188 259.815)",
    );
    // `%` lightness and `deg` hue stay.
    expect(formatColourLike("oklch(62% 0.19 259deg)", "#ff0000")).toBe(
      "oklch(63% 0.26 29deg)",
    );
    // Alpha syntax stays; the picker's own alpha wins when it has one.
    expect(formatColourLike("oklch(0.62 0.19 259 / 50%)", "#ff0000")).toBe(
      "oklch(0.63 0.26 29 / 50%)",
    );
    expect(formatColourLike("oklch(0.62 0.19 259 / 50%)", "#ff000040")).toBe(
      "oklch(0.63 0.26 29 / 25%)",
    );
  });

  it("keeps the previous hue for a grey", () => {
    expect(formatColourLike("oklch(0.62 0.19 259)", "#808080")).toBe(
      "oklch(0.6 0 259)",
    );
    expect(formatColourLike("hsl(210 40% 50%)", "#808080")).toBe(
      "hsl(210 0% 50%)",
    );
  });

  it("writes hsl with or without commas, %, deg and alpha as before", () => {
    expect(formatColourLike("hsl(221.2 83.2% 53.3%)", "#ff0000")).toBe(
      "hsl(0 100% 50%)",
    );
    expect(formatColourLike("hsl(221, 83%, 53%)", "#3b82f6")).toBe(
      "hsl(217, 91%, 60%)",
    );
    expect(formatColourLike("hsla(221, 83%, 53%, 0.5)", "#3b82f6")).toBe(
      "hsla(217, 91%, 60%, 0.5)",
    );
    expect(formatColourLike("hsl(221deg 83% 53% / 0.8)", "#3b82f6")).toBe(
      "hsl(217deg 91% 60% / 0.8)",
    );
    // shadcn's unitless channels have no function; that isn't a colour this reads, so the value is written as given.
    expect(formatColourLike("221.2 83.2% 53.3%", "#ff0000")).toBe("#ff0000");
  });

  it("writes rgb with slash alpha, commas or percentages as before", () => {
    expect(formatColourLike("rgb(37 99 235 / 50%)", "#ff3366")).toBe(
      "rgb(255 51 102 / 50%)",
    );
    expect(formatColourLike("rgb(37 99 235 / 0.5)", "#ff336680")).toBe(
      "rgb(255 51 102 / 0.5)",
    );
    expect(formatColourLike("rgba(37, 99, 235, 0.5)", "#ff3366")).toBe(
      "rgba(255, 51, 102, 0.5)",
    );
    expect(formatColourLike("rgb(37, 99, 235)", "rgb(1 2 3)")).toBe(
      "rgb(1, 2, 3)",
    );
    expect(formatColourLike("rgb(10% 20% 30%)", "#ff0000")).toBe(
      "rgb(100% 0% 0%)",
    );
    // No alpha before, a translucent pick: the alpha is added in the value's own syntax.
    expect(formatColourLike("rgb(37 99 235)", "#ff336680")).toBe(
      "rgb(255 51 102 / 0.5)",
    );
  });

  it("writes 3, 4, 6 and 8 digit hex as before, in the same case", () => {
    expect(formatColourLike("#fff", "#000000")).toBe("#000");
    expect(formatColourLike("#fff", "#123456")).toBe("#123456");
    expect(formatColourLike("#FFFFFF", "#ff3366")).toBe("#FF3366");
    expect(formatColourLike("#2563eb80", "#ff3366")).toBe("#ff336680");
    expect(formatColourLike("#2563eb", "rgb(255 51 102)")).toBe("#ff3366");
    expect(formatColourLike("#2563eb", "#ff336680")).toBe("#ff336680");
    expect(formatColourLike("#fff8", "#000000")).toBe("#0008");
  });

  it("returns the previous value byte-for-byte when the colour didn't change", () => {
    // Out of sRGB: the editor can only show its clamped hex; picking that hex again is a no-op.
    const p3 = "oklch(0.7 0.35 150)";
    expect(formatColourLike(p3, "#00c900")).not.toBe(p3); // (a sanity check that the next case is the clamp, not luck)
    const clamped = clampedHex(p3);
    expect(formatColourLike(p3, clamped)).toBe(p3);
    expect(formatColourLike("hsl(221.2 83.2% 53.3%)", "#2563eb")).toBe(
      "hsl(221.2 83.2% 53.3%)",
    );
    expect(formatColourLike("rgb(37 99 235 / 50%)", "#2563eb")).toBe(
      "rgb(37 99 235 / 50%)",
    );
    expect(formatColourLike("#FFF", "#ffffff")).toBe("#FFF");
  });

  it("writes anything but a picker colour as given", () => {
    expect(formatColourLike("oklch(0.62 0.19 259)", "oklch(0.5 0.1 100)")).toBe(
      "oklch(0.5 0.1 100)",
    );
    expect(formatColourLike("#2563eb", "hsl(0 100% 50%)")).toBe(
      "hsl(0 100% 50%)",
    );
    expect(formatColourLike("#2563eb", "var(--color-brand)")).toBe(
      "var(--color-brand)",
    );
    expect(formatColourLike("var(--color-brand)", "#ff3366")).toBe("#ff3366");
    expect(formatColourLike("color-mix(in oklch, red, blue)", "#ff3366")).toBe(
      "#ff3366",
    );
    expect(formatColourLike("1.25rem", "2rem")).toBe("2rem");
    expect(formatColourLike("oklch(0.62 none 259)", "#ff3366")).toBe("#ff3366");
  });

  it("knows the picker forms", () => {
    expect(isPickerColour("#abc")).toBe(true);
    expect(isPickerColour("rgb(1, 2, 3)")).toBe(true);
    expect(isPickerColour("oklch(0.5 0.1 100)")).toBe(false);
    expect(isPickerColour("red")).toBe(false);
  });
});

/** The hex an sRGB-only editor shows for an oklch value (each channel clamped), computed independently. */
function clampedHex(oklch: string): string {
  const [L, C, H] = /oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/
    .exec(oklch)!
    .slice(1)
    .map(Number) as [number, number, number];
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const enc = (v: number) =>
    v <= 0.0031308
      ? 12.92 * v
      : 1.055 * Math.abs(v) ** (1 / 2.4) * Math.sign(v) - 0.055;
  return `#${lin
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, enc(v))) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

describe("formatNewColourLike (TK-5, a new token next to a colour token)", () => {
  it("takes the neighbour's notation and precision but the new colour's own alpha", () => {
    expect(formatNewColourLike("oklch(0.637 0.237 25.331)", "#3b82f6")).toBe(
      "oklch(0.623 0.188 259.815)",
    );
    // The neighbour's alpha isn't inherited; the new colour's alpha uses the neighbour's alpha syntax.
    expect(formatNewColourLike("rgb(15 23 42 / 50%)", "#ff3366")).toBe(
      "rgb(255 51 102)",
    );
    expect(formatNewColourLike("rgb(15 23 42 / 50%)", "#ff336680")).toBe(
      "rgb(255 51 102 / 50%)",
    );
    expect(formatNewColourLike("hsl(220, 13%, 91%)", "rgb(255, 51, 102)")).toBe(
      "hsl(345, 100%, 60%)",
    );
    // Already the neighbour's notation: as given.
    expect(formatNewColourLike("#2563eb1a", "#f0f")).toBe("#f0f");
    expect(
      formatNewColourLike("rgb(15 23 42 / 50%)", "rgb(255, 51, 102)"),
    ).toBe("rgb(255, 51, 102)");
    // An rgb() from a computed style next to a hex token: hex, the neighbour's length and case.
    expect(formatNewColourLike("#FFF", "rgb(255, 51, 102)")).toBe("#F36");
    expect(formatNewColourLike("#2563eb1a", "rgb(255 51 102)")).toBe("#ff3366");
  });

  it("writes the value as given next to anything but a colour, or when it isn't a picker colour", () => {
    expect(formatNewColourLike("var(--color-ink)", "#ff3366")).toBe("#ff3366");
    expect(formatNewColourLike("0.5rem", "#ff3366")).toBe("#ff3366");
    expect(
      formatNewColourLike("oklch(0.62 0.19 259)", "hsl(345 100% 60%)"),
    ).toBe("hsl(345 100% 60%)");
    expect(formatNewColourLike("oklch(0.62 0.19 259)", "12px")).toBe("12px");
  });
});
