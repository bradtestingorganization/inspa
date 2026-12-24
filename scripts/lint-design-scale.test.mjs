// The design-scale lint: which numbers it moves to a token, and which it leaves. See lint-design-scale.mjs.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { radiusToken, scan, sizeToken } from "./lint-design-scale.mjs";

const fix = (css) => scan(css).fixed;

describe("lint-design-scale", () => {
  it("puts a corner or a text size on the nearest step", () => {
    expect([4, 6, 9, 14, 20, 99].map(radiusToken)).toEqual(["--r-1", "--r-2", "--r-3", "--r-4", "--r-5", "--r-pill"]);
    expect([10, 11, 12, 13, 14, 17, 26].map(sizeToken)).toEqual([
      "--fs-mark",
      "--fs-label",
      "--fs-small",
      "--fs-ui",
      "--fs-body",
      "--fs-heading",
      "--fs-title",
    ]);
    expect(fix(".a { border-radius: 10px 10px 0 0; font-size: 12.5px; }")).toBe(".a { border-radius: var(--r-3) var(--r-3) 0 0; font-size: var(--fs-ui); }");
  });

  it("changes only the size in `font`, never the line height", () => {
    expect(fix(".a { font: 500 12px/16px var(--sans); }")).toBe(".a { font: 500 var(--fs-small)/16px var(--sans); }");
    expect(fix(".a { font: 500 var(--fs-ui) / 18px var(--sans); }")).toBe(".a { font: 500 var(--fs-ui) / 18px var(--sans); }");
  });

  it("leaves marks of 2 px and under, sizes that follow the zoom, and comments", () => {
    for (const css of [".a { border-radius: 2px; }", ".a { border-radius: calc(8 * var(--v-px)); }", "/* border-radius: 8px */", ".a { width: 12px; }"]) {
      expect(scan(css)).toEqual({ fixed: css, found: [] });
    }
  });

  it("says the line it found something on", () => {
    expect(scan("/* one\n two */\n.a {\n  border-radius: 8px;\n}").found).toEqual([{ line: 4, was: "border-radius: 8px", now: "var(--r-3)" }]);
  });

  it("finds nothing off the scale in this repo", () => {
    const run = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "lint-design-scale.mjs")], { encoding: "utf8" });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });
});
