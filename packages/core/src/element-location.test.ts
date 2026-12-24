import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { elementLocation } from "./element-location.js";

const root = mkdtempSync(join(tmpdir(), "inspa-element-location-"));
mkdirSync(join(root, "src"));
writeFileSync(join(root, "src/A.tsx"), `export const A = () => (\n  <main>\n    <h1>Hi</h1>\n    <b>one</b> <i>two</i>\n  </main>\n);\n`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("elementLocation", () => {
  it("gives the column of the one element on the line, when it is missing or off", () => {
    expect(elementLocation(root, "src/A.tsx:3")).toBe("src/A.tsx:3:5");
    expect(elementLocation(root, "src/A.tsx:3:7")).toBe("src/A.tsx:3:5");
    expect(elementLocation(root, "src/A.tsx:3:5")).toBe("src/A.tsx:3:5");
  });
  it("guesses nothing: two elements on the line, none, no such file, or outside the project", () => {
    for (const src of ["src/A.tsx:4:1", "src/A.tsx:1", "src/B.tsx:3", "../A.tsx:3", "index.html:3"]) expect(elementLocation(root, src)).toBe(src);
  });
});
