// Skeleton rows (#1152): N aria-hidden rows in an aria-busy container, a shimmer that reduced motion
// turns off, and a container that is exactly count × row height so swapping in content does not shift.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { cssFiles, readCss } from "./test/css.js";
import { SKELETON_ROW_HEIGHT, Skeleton, SkeletonRows } from "./Skeleton";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(here, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const skeletonCss = read("skeleton.css");
const tokens = readCss("tokens.css").replace(/\/\*[\s\S]*?\*\//g, "");

afterEach(cleanup);

/** The body of the first `@media <query> { ... }` block, matched by brace depth. */
function mediaBlock(css: string, query: string): string {
  const start = css.indexOf(`@media ${query}`);
  if (start < 0) return "";
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  return "";
}

/** Declarations of the top-level rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`(?:^|})\\s*${esc}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
}

const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`))?.[1]?.trim();

/** Resolve a length to px using tokens.css (var(--x), calc(n * var(--x)), Npx). */
function px(value: string, vars: Record<string, string>): number {
  const v = value.trim();
  const calc = v.match(/^calc\((\d+)\s*\*\s*(.+)\)$/);
  if (calc) return Number(calc[1]) * px(calc[2]!, vars);
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  if (ref) return px(vars[ref[1]!] ?? tokenValue(ref[1]!), vars);
  const n = v.match(/^(\d+(?:\.\d+)?)px$/);
  if (n) return Number(n[1]);
  throw new Error(`cannot resolve ${v}`);
}
const tokenValue = (name: string) => decl(tokens, name) ?? "";

describe("<SkeletonRows> (#1152)", () => {
  it("renders N aria-hidden rows inside an aria-busy container", () => {
    render(<SkeletonRows count={5} />);
    const box = screen.getByTestId("skeleton-rows");
    expect(box.getAttribute("aria-busy")).toBe("true");
    expect(box.getAttribute("role")).toBe("status");
    expect(box.getAttribute("aria-label")).toBe("Loading");
    const rows = box.querySelectorAll(".ip-skeleton-row");
    expect(rows).toHaveLength(5);
    for (const r of rows) expect(r.getAttribute("aria-hidden")).toBe("true");
    expect(box.querySelectorAll(".ip-skeleton")).toHaveLength(5);
  });

  it("renders nothing inside for count 0 and floors fractional counts", () => {
    const { rerender } = render(<SkeletonRows count={0} />);
    expect(screen.getByTestId("skeleton-rows").children).toHaveLength(0);
    rerender(<SkeletonRows count={2.7} />);
    expect(screen.getByTestId("skeleton-rows").children).toHaveLength(2);
  });

  it("takes a custom label, class and row height", () => {
    render(<SkeletonRows count={3} rowHeight={36} label="Loading layers" className="ip-layers-skel" />);
    const box = screen.getByRole("status", { name: "Loading layers" });
    expect(box.className).toBe("ip-skeleton-rows ip-layers-skel");
    expect(box.style.getPropertyValue("--ip-skel-row")).toBe("36px");
    expect(px(box.style.blockSize, { "--ip-skel-row": "36px" })).toBe(108);
  });

  it("swapping skeleton for content keeps the container height at the default row height (no layout shift)", () => {
    const count = 4;
    render(<SkeletonRows count={count} />);
    const box = screen.getByTestId("skeleton-rows");
    const row = box.style.getPropertyValue("--ip-skel-row");
    expect(row).toBe(SKELETON_ROW_HEIGHT);
    const vars = { "--ip-skel-row": row };
    // Default row height is the panel row height token: 28px.
    expect(px(row, vars)).toBe(28);
    // The container is declared as exactly count × row height…
    const skeletonHeight = px(box.style.blockSize, vars);
    expect(skeletonHeight).toBe(count * 28);
    // …each row is exactly one row height, and nothing in skeleton.css adds space between or around them,
    // so the rows fill it exactly, the same as `count` content rows of the default height.
    const rowRule = rule(skeletonCss, ".ip-skeleton-row");
    expect(decl(rowRule, "block-size")).toBe("var(--ip-skel-row, var(--ip-control-md))");
    expect(decl(rowRule, "box-sizing")).toBe("border-box");
    expect(decl(rowRule, "margin")).toBe("0");
    const boxRule = rule(skeletonCss, ".ip-skeleton-rows");
    for (const p of ["margin", "padding", "gap"]) expect(decl(boxRule, p)).toBe("0");
    expect(decl(boxRule, "border")).toBeUndefined();
    const contentHeight = Array.from({ length: count }, () => px(SKELETON_ROW_HEIGHT, vars)).reduce((a, b) => a + b, 0);
    expect(skeletonHeight).toBe(contentHeight);
  });
});

describe("<Skeleton> (#1152)", () => {
  it("renders one aria-hidden bar at the given size", () => {
    render(<Skeleton width={120} height="1em" />);
    const bar = screen.getByTestId("skeleton");
    expect(bar.getAttribute("aria-hidden")).toBe("true");
    expect(bar.style.inlineSize).toBe("120px");
    expect(bar.style.blockSize).toBe("1em");
  });
});

describe("skeleton.css (#1152)", () => {
  it("is imported once, from styles.css", () => {
    // Every packages/ui/src/*.css, found rather than listed.
    const imports = cssFiles()
      .map((f) => (read(f).match(/@import\s+"\.\/skeleton\.css";/g) ?? []).length)
      .reduce((a, b) => a + b, 0);
    expect(imports).toBe(1);
    expect(read("styles.css")).toContain('@import "./skeleton.css";');
  });

  it("draws bars from the semantic tokens, not literal colours", () => {
    expect(decl(rule(skeletonCss, ".ip-skeleton"), "background")).toBe("var(--ip-border)");
    expect(skeletonCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|--ip-gray-/i);
  });

  it("shimmers with the motion tokens only under prefers-reduced-motion: no-preference", () => {
    const animated = mediaBlock(skeletonCss, "(prefers-reduced-motion: no-preference)");
    expect(animated).toMatch(/animation:\s*ip-skeleton-shimmer\s+calc\(var\(--dur-base\)[^;]*var\(--ease-standard\)/);
    // Outside that block nothing animates, so reduced motion disables the shimmer…
    const outside = skeletonCss.replace(animated, "");
    expect(outside).not.toMatch(/(^|[;{\s])(animation|transition)\s*:/);
    // …and the shimmer layer is invisible and still by default.
    const after = rule(skeletonCss, ".ip-skeleton::after");
    expect(decl(after, "opacity")).toBe("0");
    expect(decl(after, "animation")).toBeUndefined();
    // tokens.css zeroes --dur-base under reduce as a second guard: it aliases --dur-3, which reduce sets to 0 (#21).
    const reduce = mediaBlock(tokens, "(prefers-reduced-motion: reduce)");
    expect(decl(tokens, "--dur-base")).toBe("var(--dur-3)");
    expect(decl(reduce, "--dur-3")).toBe("0ms");
  });

  it("only animates transform", () => {
    const frames = skeletonCss.match(/@keyframes ip-skeleton-shimmer\s*\{([\s\S]*?\})\s*\}/)?.[1] ?? "";
    const props = [...frames.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]);
    expect(props.length).toBeGreaterThan(0);
    expect(new Set(props)).toEqual(new Set(["transform"]));
  });
});
