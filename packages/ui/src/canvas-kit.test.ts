// The canvas kit in the editor (#24): styles.css brings in @inspa/kit/canvas.css (through canvas-kit.css, after
// tokens.css), and every token the kit reads is an inspa token defined in tokens.css, with the master doc's values for
// the kit's own colours. Reads the files: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCss, styleImports } from "./test/css.js";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "..", "package.json"));
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const kitCss = strip(readFileSync(require.resolve("@inspa/kit/canvas.css"), "utf8"));
const tokens = strip(readCss("tokens.css"));
const rootBody = tokens.slice(tokens.search(/^:root\s*\{/m), tokens.indexOf("}", tokens.search(/^:root\s*\{/m)));
const defined = new Map([...rootBody.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));

describe("the canvas kit in the editor (#24)", () => {
  it("styles.css loads canvas-kit.css, which imports @inspa/kit/canvas.css", () => {
    expect(styleImports()).toContain("canvas-kit.css");
    expect(styleImports().indexOf("canvas-kit.css")).toBeGreaterThan(styleImports().indexOf("tokens.css"));
    expect(strip(readCss("canvas-kit.css")).trim()).toBe('@import "@inspa/kit/canvas.css";');
  });

  it("reads only inspa tokens that tokens.css defines (its own --k-* aside)", () => {
    const read = new Set([...kitCss.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!).filter((n) => !n.startsWith("--k-")));
    expect(read.size).toBeGreaterThan(10);
    for (const name of read) {
      expect(name, `${name} is an Ink name, not an inspa token`).not.toMatch(/^--ip-/);
      expect(defined.has(name), `${name} is not defined in tokens.css`).toBe(true);
    }
  });

  it("defines the kit's colours with the master doc's values", () => {
    expect(defined.get("--spark-rest")).toBe("rgba(190, 24, 93, 0.1)");
    expect(defined.get("--measure")).toBe("#e2366f");
    expect(defined.get("--measure-soft")).toBe("rgba(226, 54, 111, 0.14)");
    expect(["--person-1", "--person-2", "--person-3", "--person-4"].map((n) => defined.get(n))).toEqual(["#0e9f6e", "#0e7490", "#b45309", "#6d28d9"]);
  });
});
