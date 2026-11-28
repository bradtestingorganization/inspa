// Studio fonts (#21): @inspa/kit bundles Instrument Sans, Instrument Serif and IBM Plex Mono offline from @fontsource,
// in the weights the master doc sets, each under SIL OFL 1.1. Nothing is fetched from a font CDN at run time.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(kit, "package.json"));
const fontsCss = readFileSync(join(kit, "fonts.css"), "utf8");
const imports = [...fontsCss.matchAll(/@import\s+"([^"]+)";/g)].map((m) => m[1]!);

const STUDIO = [
  { pkg: "@fontsource/instrument-sans", family: "Instrument Sans", files: ["400.css", "500.css", "600.css", "700.css"] },
  { pkg: "@fontsource/instrument-serif", family: "Instrument Serif", files: ["400.css", "400-italic.css"] },
  { pkg: "@fontsource/ibm-plex-mono", family: "IBM Plex Mono", files: ["400.css", "500.css"] },
] as const;

describe("@inspa/kit Studio fonts (#21)", () => {
  it("fonts.css imports exactly the Studio weights, and nothing from the network", () => {
    expect(imports).toEqual(STUDIO.flatMap((f) => f.files.map((file) => `${f.pkg}/${file}`)));
    expect(fontsCss).not.toMatch(/https?:\/\//);
  });

  it("declares each @fontsource package as a dependency of the kit", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { dependencies?: Record<string, string>; exports: Record<string, string> };
    for (const f of STUDIO) expect(pkg.dependencies?.[f.pkg], f.pkg).toMatch(/^\^5\./);
    expect(pkg.exports["./fonts.css"]).toBe("./fonts.css");
  });

  for (const f of STUDIO) {
    it(`${f.family}: every imported file resolves, names the family and ships its woff2 files`, () => {
      for (const file of f.files) {
        const path = require.resolve(`${f.pkg}/${file}`);
        const css = readFileSync(path, "utf8");
        expect(css).toContain(`font-family: '${f.family}'`);
        const urls = [...css.matchAll(/url\((\.\/files\/[^)]+\.woff2)\)/g)].map((m) => m[1]!);
        expect(urls.length, `${f.pkg}/${file} woff2 sources`).toBeGreaterThan(0);
        for (const url of urls) expect(existsSync(join(dirname(path), url)), url).toBe(true);
      }
    });

    it(`${f.family}: is licensed under the SIL Open Font License 1.1`, () => {
      const dir = dirname(require.resolve(`${f.pkg}/package.json`));
      expect(readFileSync(join(dir, "LICENSE"), "utf8")).toContain("SIL Open Font License, Version 1.1");
    });
  }
});
