import { describe, expect, it } from "vitest";
import { rewriteClassList, splitVariants } from "./classes.js";
import { themeFrom, themeDeclarations, type TailwindTheme } from "./theme.js";

const theme: TailwindTheme = themeFrom(
  themeDeclarations(`@theme default {
    --spacing: 0.25rem;
    --color-red-500: oklch(63.7% 0.237 25.331);
    --color-blue-600: #2563eb;
    --color-white: #fff;
    --radius-md: 0.375rem;
    --radius-lg: 0.5rem;
    --text-sm: 0.875rem;
    --text-sm--line-height: 1.25rem;
    --text-base: 1rem;
    --font-weight-bold: 700;
    --font-weight-normal: 400;
    --leading-tight: 1.25;
    --tracking-wide: 0.025em;
    --font-sans: ui-sans-serif, system-ui;
  }
  @theme { --spacing-gutter: 20px; --color-brand: #ff3366; }`),
  4,
);

const rw = (classes: string, ...changes: Array<{ prop: string; value: string; token?: string; state?: string }>) => {
  const r = rewriteClassList(classes, changes, theme);
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe("one side of the padding", () => {
  const theme = themeFrom([], 4);
  const run = (classes: string, prop: string, value: string) => {
    const r = rewriteClassList(classes, [{ prop, value }], theme);
    return r.ok ? r.classes : r.error;
  };
  it("changes only that side's class", () => {
    expect(run("flex h-9 px-4 py-2", "padding-inline", "var(--spacing-10)")).toBe("flex h-9 px-10 py-2");
    expect(run("pl-2 pr-4 py-2", "padding-inline", "var(--spacing-10)")).toBe("px-10 py-2");
    expect(run("p-4", "padding-inline", "40px")).toBe("p-4 px-10");
  });
  it("changes the size's class that shows at the page's width", () => {
    const at = (classes: string, width: number, prop = "padding-inline") => {
      const r = rewriteClassList(classes, [{ prop, value: "40px" }], theme, width);
      return r.ok ? r.classes : r.error;
    };
    expect(at("px-4 sm:px-6 lg:px-8", 1280)).toBe("px-4 sm:px-6 lg:px-10");
    expect(at("px-4 sm:px-6 lg:px-8", 390)).toBe("px-10 sm:px-6 lg:px-8");
    expect(at("p-4 md:p-8", 1280)).toBe("p-4 md:p-8 md:px-10");
    expect(at("px-4 md:py-6 hover:px-2", 1280)).toBe("px-10 md:py-6 hover:px-2");
  });
  it("never writes a scale step as a variable Tailwind doesn't declare", () => {
    expect(run("p-4", "padding", "var(--spacing-2) var(--spacing-10)")).toBe("py-2 px-10");
    expect(run("gap-4", "gap", "var(--spacing-2) var(--spacing-0_5)")).toBe("gap-y-2 gap-x-0.5");
  });
});

describe("the Design panel's other controls", () => {
  const one = (classes: string, prop: string, value: string) => rw(classes, { prop, value }).classes;
  it("writes the class Tailwind has, over the one it replaces", () => {
    expect(one("absolute p-4", "position", "relative")).toBe("relative p-4");
    expect(one("-top-2 left-4", "top", "8px")).toBe("top-2 left-4");
    expect(one("left-4", "left", "-13px")).toBe("-left-[13px]");
    expect(one("z-10", "z-index", "7")).toBe("z-[7]");
    expect(one("object-cover object-top", "object-fit", "contain")).toBe("object-contain object-top");
    expect(one("object-cover object-top", "object-position", "100% 0%")).toBe("object-cover object-[100%_0%]");
    expect(one("object-top", "object-position", "50% 50%")).toBe("object-center");
    expect(one("underline text-sm", "text-decoration", "none")).toBe("no-underline text-sm");
    expect(one("text-sm", "text-transform", "uppercase")).toBe("text-sm uppercase");
    expect(one("flex flex-row", "flex-wrap", "wrap")).toBe("flex flex-row flex-wrap");
    expect(one("aspect-video", "aspect-ratio", "1 / 1")).toBe("aspect-square");
    expect(one("aspect-video", "aspect-ratio", "4 / 3")).toBe("aspect-[4/3]");
    expect(one("rotate-45", "rotate", "-12deg")).toBe("-rotate-12");
    expect(one("blur-sm grayscale", "filter", "blur(3px)")).toBe("blur-[3px] grayscale");
    expect(one("grid grid-cols-2", "grid-template-columns", "repeat(3, minmax(0, 1fr))")).toBe("grid grid-cols-3");
    expect(one("rounded-md rounded-t-lg", "border-radius", "8px 8px 0px 0px")).toBe("rounded-[8px_8px_0px_0px]");
  });
  it("writes a gradient over Tailwind's own and its stops, and takes one away", () => {
    const to = "linear-gradient(90deg, var(--color-brand) 0%, #fff 100%)";
    expect(one("bg-white bg-linear-to-r from-red-500 to-blue-600 p-4", "background-image", to)).toBe(
      "bg-white bg-[linear-gradient(90deg,var(--color-brand)_0%,#fff_100%)] p-4",
    );
    expect(one("bg-white bg-[linear-gradient(red,blue)]", "background-image", "none")).toBe("bg-white bg-none");
  });
});

describe("themeFrom", () => {
  it("reads the scale and skips per-utility sub-variables", () => {
    expect(theme.spacingPx).toBe(4);
    expect(theme.radius).toEqual({ md: 6, lg: 8 });
    expect(theme.fontSize).toEqual({ sm: 14, base: 16 });
    expect(theme.spacing).toEqual({ gutter: 20 });
    expect(theme.colors.brand).toBe("#ff3366");
  });
});

describe("rewriteClassList", () => {
  it("replaces the padding utility and keeps every other class in place", () => {
    const r = rw("flex p-4 text-sm", { prop: "padding", value: "24px" });
    expect(r.classes).toBe("flex p-6 text-sm");
    expect(r.added).toEqual(["p-6"]);
    expect(r.removed).toEqual(["p-4"]);
    expect(r.offSystem).toEqual([]);
  });

  it("uses the token name when there is one, including half steps and named spacing", () => {
    expect(rw("p-4", { prop: "padding", value: "var(--spacing-0_5, 2px)", token: "--spacing-0_5" }).classes).toBe("p-0.5");
    expect(rw("px-2", { prop: "padding", value: "20px" }).classes).toBe("p-gutter");
  });

  it("writes an arbitrary value for an off-scale value and flags it off-system", () => {
    const r = rw("p-4", { prop: "padding", value: "13px" });
    expect(r.classes).toBe("p-[13px]");
    expect(r.offSystem).toEqual(["p-[13px]"]);
  });

  it("collapses shorthand padding and replaces per-side utilities", () => {
    expect(rw("pt-2 pl-3 block", { prop: "padding", value: "8px 16px" }).classes).toBe("py-2 px-4 block");
    expect(rw("p-2", { prop: "padding", value: "4px 8px 12px" }).classes).toBe("pt-1 px-2 pb-3");
  });

  it("sets one side without touching the shorthand", () => {
    expect(rw("p-4", { prop: "padding-left", value: "20px" }).classes).toBe("p-4 pl-gutter");
    expect(rw("mt-2", { prop: "margin-top", value: "-8px" }).classes).toBe("-mt-2");
  });

  it("adds a utility when the property had none", () => {
    expect(rw("flex", { prop: "gap", value: "12px" }).classes).toBe("flex gap-3");
  });

  it("maps sizing: Fill / Hug / Fixed", () => {
    expect(rw("w-64", { prop: "width", value: "100%" }).classes).toBe("w-full");
    expect(rw("w-full", { prop: "width", value: "fit-content" }).classes).toBe("w-fit");
    expect(rw("", { prop: "flex", value: "1 1 0" }, { prop: "min-width", value: "0" }).classes).toBe("flex-1 min-w-0");
    expect(rw("flex-1 flex", { prop: "flex", value: "0 0 auto" }).classes).toBe("flex-none flex");
    expect(rw("", { prop: "align-self", value: "stretch" }, { prop: "height", value: "auto" }).classes).toBe("self-stretch h-auto");
  });

  it("maps colours to palette names, distinguishing text colour from text size", () => {
    expect(rw("text-sm text-white", { prop: "color", value: "var(--color-red-500)", token: "--color-red-500" }).classes).toBe("text-sm text-red-500");
    expect(rw("bg-white/50 rounded", { prop: "background-color", value: "#2563eb" }).classes).toBe("bg-blue-600 rounded");
    expect(rw("bg-white", { prop: "background-color", value: "rgb(255, 255, 255)" }).added).toEqual([]);
    const off = rw("bg-white", { prop: "background-color", value: "#123456" });
    expect(off.classes).toBe("bg-[#123456]");
    expect(off.offSystem).toEqual(["bg-[#123456]"]);
  });

  it("matches an oklch theme colour by its computed rgb", () => {
    expect(rw("", { prop: "color", value: "oklch(63.7% 0.237 25.331)" }).classes).toBe("text-red-500");
  });

  it("type: size, weight, line height, letter spacing, family", () => {
    expect(rw("text-sm text-red-500", { prop: "font-size", value: "16px" }).classes).toBe("text-base text-red-500");
    expect(rw("text-sm", { prop: "font-size", value: "13px" }).classes).toBe("text-[13px]");
    expect(rw("font-normal font-sans", { prop: "font-weight", value: "700" }).classes).toBe("font-bold font-sans");
    // A font is not a weight, whichever way it is written.
    const inter = { prop: "font-family", value: "var(--font-inter)", token: "--font-inter" };
    expect(rw("font-bold font-sans", inter).classes).toBe("font-bold font-[family-name:var(--font-inter)]");
    expect(rw("font-(family-name:--font-inter) font-bold", { ...inter, value: "var(--font-sans)", token: "--font-sans" }).classes).toBe("font-sans font-bold");
    expect(rw("font-[family-name:var(--font-inter)]", { prop: "font-weight", value: "700" }).classes).toBe("font-[family-name:var(--font-inter)] font-bold");
    expect(rw("", { prop: "line-height", value: "1.25" }).classes).toBe("leading-tight");
    expect(rw("", { prop: "letter-spacing", value: "var(--tracking-wide)", token: "--tracking-wide" }).classes).toBe("tracking-wide");
  });

  it("radius, opacity, alignment and hide", () => {
    expect(rw("rounded rounded-t-lg", { prop: "border-radius", value: "8px" }).classes).toBe("rounded-lg");
    expect(rw("rounded rounded-tl-lg", { prop: "border-top-left-radius", value: "30px" }).classes).toBe("rounded rounded-tl-[30px]");
    expect(rw("rounded-xl", { prop: "border-bottom-right-radius", value: "0px" }).classes).toBe("rounded-xl rounded-br-none");
    expect(rw("rounded-md", { prop: "border-radius", value: "9999px" }).classes).toBe("rounded-full");
    expect(rw("opacity-100", { prop: "opacity", value: "0.5" }).classes).toBe("opacity-50");
    expect(rw("text-left text-sm", { prop: "text-align", value: "center" }).classes).toBe("text-center text-sm");
    expect(rw("flex items-start", { prop: "align-items", value: "center" }).classes).toBe("flex items-center");
    expect(rw("flex p-2", { prop: "display", value: "none" }).classes).toBe("hidden p-2");
    expect(rw("hidden p-2", { prop: "display", value: "revert" }).classes).toBe("p-2");
  });

  it("puts a state change behind its variant and leaves the resting utility alone", () => {
    const r = rw("bg-white hover:bg-white", { prop: "background-color", value: "#2563eb", state: "hover" });
    expect(r.classes).toBe("bg-white hover:bg-blue-600");
    expect(rw("", { prop: "color", value: "#fff", state: "expanded" }).classes).toBe("aria-expanded:text-white");
  });

  it("does not touch utilities behind other variants", () => {
    expect(rw("p-4 md:p-8", { prop: "padding", value: "8px" }).classes).toBe("p-2 md:p-8");
  });

  it("changes the value a condition in the component sets, which would win over the plain class", () => {
    const button = `cva("h-9", { variants: { size: { default: 'px-4 py-2 has-[>svg]:px-3', sm: "px-3 has-[>svg]:px-2.5" } } })`;
    const put = (list: string, value: string, from: string) => {
      const r = rewriteClassList(list, [{ prop: "padding-inline", value, from }], theme, 1280, button);
      return r.ok && r.classes;
    };
    expect(put("space-x-1", "40px", "12px")).toBe("space-x-1 px-10 has-[>svg]:px-10");
    expect(put("space-x-1 px-10 has-[>svg]:px-10", "8px", "40px")).toBe("space-x-1 px-2 has-[>svg]:px-2");
    expect(put("space-x-1", "40px", "16px")).toBe("space-x-1 px-10");
  });

  it("refuses what it can't write", () => {
    const r = rewriteClassList("p-4", [{ prop: "box-sizing", value: "0 1px 2px black" }], theme);
    expect(r.ok).toBe(false);
  });
});

describe("splitVariants", () => {
  it("splits variants outside brackets", () => {
    expect(splitVariants("md:hover:bg-[url(a:b)]")).toEqual({ variants: "md:hover:", base: "bg-[url(a:b)]" });
    expect(splitVariants("!p-4")).toEqual({ variants: "", base: "p-4" });
  });

  it("writes a border's width and style, and a shadow, without touching the border's colour", () => {
    const r = rewriteClassList(
      "border border-red-500 shadow-sm",
      [
        { prop: "border-width", value: "2px" },
        { prop: "border-style", value: "dashed" },
        { prop: "box-shadow", value: "0 1px 2px red", token: "--shadow-lg" },
      ],
      theme,
    );
    expect(r.ok && r.classes).toBe("border-2 border-red-500 shadow-lg border-dashed");
  });
});
