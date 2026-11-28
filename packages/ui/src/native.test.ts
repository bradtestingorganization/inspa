// Native details (#1238): scrollbars, selection, caret, autofill and number spinners take our tokens.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cssFiles } from "./test/css.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(here, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const native = read("native.css");

/** The declarations of the first rule whose selector list contains `selector`. */
function rule(css: string, selector: string): string {
  const at = css.indexOf(selector);
  if (at < 0) return "";
  const open = css.indexOf("{", at);
  return css.slice(open + 1, css.indexOf("}", open));
}

describe("native.css (#1238)", () => {
  it("is imported exactly once, from styles.css, after pixel.css", () => {
    const styles = read("styles.css");
    const imports = styles.match(/@import\s+"\.\/native\.css";/g) ?? [];
    expect(imports).toHaveLength(1);
    expect(styles.indexOf('@import "./native.css"')).toBeGreaterThan(styles.indexOf('@import "./pixel.css"'));
    // No other stylesheet pulls it in (every packages/ui/src/*.css, found rather than listed).
    for (const f of cssFiles().filter((f) => f !== "styles.css" && f !== "native.css")) {
      expect(read(f), f).not.toContain("native.css");
    }
  });

  it("owns the scrollbar styling: thin, themed, and WebKit too", () => {
    expect(read("kit.css")).not.toContain("scrollbar-color");
    expect(rule(native, "* {")).toMatch(/scrollbar-width:\s*thin/);
    expect(rule(native, "* {")).toMatch(/scrollbar-color:\s*var\(--ip-border-strong\)\s+transparent/);
    expect(rule(native, "::-webkit-scrollbar {")).toMatch(/width:\s*8px/);
    expect(rule(native, "::-webkit-scrollbar-thumb {")).toContain("var(--ip-border-strong)");
    expect(rule(native, "::-webkit-scrollbar-thumb:hover")).toMatch(/var\(--ip-/);
    expect(rule(native, "::-webkit-scrollbar-track")).toContain("transparent");
  });

  it("themes selection and caret", () => {
    const sel = rule(native, "::selection");
    expect(sel).toMatch(/background:\s*var\(--ip-(selected|accent-soft)\)/);
    expect(sel).toMatch(/color:\s*var\(--ip-text\)/);
    expect(native).not.toMatch(/\.ip-frame[^{]*::selection/);
    expect(rule(native, "input, textarea")).toMatch(/caret-color:\s*var\(--ip-accent\)/);
  });

  it("keeps the field colours under autofill", () => {
    const auto = rule(native, "input:-webkit-autofill");
    expect(auto).toMatch(/-webkit-text-fill-color:\s*var\(--ip-text\)/);
    expect(auto).toMatch(/box-shadow:[^;]*var\(--ip-bg\)\s+inset/);
  });

  it("hides number spin buttons", () => {
    expect(rule(native, 'input[type="number"] {')).toMatch(/(^|[\s;])appearance:\s*textfield/);
    expect(native).toContain("::-webkit-inner-spin-button");
    expect(rule(native, "::-webkit-inner-spin-button")).toMatch(/-webkit-appearance:\s*none/);
  });
});
