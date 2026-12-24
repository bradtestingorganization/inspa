// The run parts Chat, History and the empty canvas share (runs.css): tokens only, the check pass's rows and the
// on-system score, their text AA in light, OS dark and .e-dark. Parses the stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as k from "./css";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(kit, "runs.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("@inspa/kit run parts", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./runs.css"]).toBe("./runs.css");
    expect(pkg.files).toContain("runs.css");
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
  });
});

describe("@inspa/kit check pass and score", () => {
  it("reads only inspa tokens, each dark under the OS setting and .e-dark", () => {
    expect(k.tokenProblems(css, [])).toEqual([]);
  });
});
