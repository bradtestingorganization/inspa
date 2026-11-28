import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildIndex, parseArgs, writeIndex } from "./theme-shots.mjs";

describe("theme-shots parseArgs", () => {
  it("defaults to the after label, no compare", () => {
    expect(parseArgs([])).toEqual({ label: "after", compare: false, help: false });
  });
  it("reads --label and --compare in both spellings", () => {
    expect(parseArgs(["--label", "before"])).toMatchObject({ label: "before", compare: false });
    expect(parseArgs(["--label=after", "--compare"])).toMatchObject({ label: "after", compare: true });
  });
  it("rejects a missing or unsafe label and unknown flags", () => {
    expect(() => parseArgs(["--label"])).toThrow(/--label/);
    expect(() => parseArgs(["--label", "../x"])).toThrow(/--label/);
    expect(() => parseArgs(["--wat"])).toThrow(/Unknown/);
  });
});

describe("theme-shots index", () => {
  let dir = "";
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  it("pairs each shot of before with the same shot of after, with a placeholder for a missing side", () => {
    const html = buildIndex({ before: ["01-editor-light.png", "01-editor-dark.png"], after: ["01-editor-light.png"] });
    expect(html).toContain('<img src="before/01-editor-light.png"');
    expect(html).toContain('<img src="after/01-editor-light.png"');
    expect(html).toContain('<img src="before/01-editor-dark.png"');
    expect(html).toContain("No after shot");
    expect(html.indexOf("editor-dark")).toBeLessThan(html.indexOf("editor-light"));
  });

  it("writes index.html from the PNGs on disk", () => {
    dir = mkdtempSync(join(tmpdir(), "theme-shots-"));
    for (const l of ["before", "after"]) {
      mkdirSync(join(dir, l));
      writeFileSync(join(dir, l, "02-tokens-dark.png"), "");
    }
    const file = writeIndex(dir);
    const html = readFileSync(file, "utf8");
    expect(html).toContain('src="before/02-tokens-dark.png"');
    expect(html).toContain('src="after/02-tokens-dark.png"');
    expect(html).not.toContain("No before shot");
  });
});
