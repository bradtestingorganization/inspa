// The launcher's stylesheets stay on Ink (#1465). The editor's CSS guards read `src/*.css`; the launcher keeps one
// stylesheet per screen in its own folders, so this guard finds every `launcher/**/*.css` itself: a new screen's
// stylesheet is held to the tokens the day it is added, with no list to edit.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCss } from "../test/css.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const FILES = walk(HERE);
const SHEETS = FILES.filter((f) => f.endsWith(".css")).map((f) => ({ file: relative(HERE, f), css: readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }));
const TOKENS = new Set([...readCss("tokens.css").matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));

/** `file: selector { prop: value }` for every declaration that matches. */
function declarations(test: (prop: string, value: string) => boolean): string[] {
  return SHEETS.flatMap(({ file, css }) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selector, body]) =>
      body!
        .split(";")
        .map((d) => d.split(":"))
        .filter(([prop, ...value]) => prop?.trim() && test(prop.trim(), value.join(":").trim()))
        .map(([prop, ...value]) => `${file}: ${selector!.trim()} { ${prop!.trim()}: ${value.join(":").trim()} }`),
    ),
  );
}

describe("launcher CSS stays on Ink tokens (#1465)", () => {
  it("finds the shell's stylesheet and at least one screen's", () => {
    expect(SHEETS.map((s) => s.file)).toContain("launcher.css");
    expect(SHEETS.some((s) => s.file.startsWith("screens"))).toBe(true);
  });

  it("has no colour literals", () => {
    expect(declarations((_, v) => /#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch|oklab|lab|lch|color)a?\(/i.test(v))).toEqual([]);
    expect(declarations((p, v) => /(^|-)(color|background|fill|stroke)$/.test(p) && /\b(white|black|red|blue|green|gr[ae]y)\b/i.test(v))).toEqual([]);
  });

  it("takes every font size, radius, shadow, duration and z-index from a token", () => {
    const literal = (v: string) => !/^(var\(--[\w-]+\)|inherit|0|none)$/.test(v);
    expect(declarations((p, v) => ["font-size", "border-radius", "box-shadow", "z-index", "transition-duration", "animation-duration"].includes(p) && literal(v))).toEqual([]);
    expect(declarations((p, v) => ["transition", "animation", "font"].includes(p) && /\d(px|ms|s)\b/.test(v))).toEqual([]);
  });

  it("uses only tokens that tokens.css defines", () => {
    const used = SHEETS.flatMap(({ file, css }) => [...css.matchAll(/var\((--[\w-]+)/g)].map((m) => `${file}: ${m[1]}`));
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((u) => !TOKENS.has(u.split(": ")[1]!))).toEqual([]);
  });

  it("never removes a focus ring from a control", () => {
    // Controls are kit classes (.ip-submit, .ip-input, ...) and keep the ring kit.css gives them.
    expect(declarations((p, v) => p === "outline" && /^(none|0)$/.test(v)).filter((d) => !/allow-focus/.test(d) && !d.includes(".ipl-setup-title {"))).toEqual([]);
  });

  it("every stylesheet is imported by a module next to it, and by nothing in the editor", () => {
    const sources = FILES.filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    for (const { file } of SHEETS) {
      const name = file.split(/[\\/]/).pop()!;
      const importers = sources.filter((f) => new RegExp(`^import "\\./${name.replace(".", "\\.")}";`, "m").test(readFileSync(f, "utf8")) && dirname(f) === dirname(join(HERE, file)));
      expect(importers.length, `${file} is not imported by a module in its own folder`).toBeGreaterThan(0);
    }
    expect(readFileSync(join(HERE, "..", "styles.css"), "utf8")).not.toMatch(/launcher/);
  });

  it("the page loads the tokens and the kit, not the editor's stylesheet or the editor", () => {
    const main = readFileSync(join(HERE, "main.tsx"), "utf8");
    expect(main).toMatch(/import "\.\.\/tokens\.css";/);
    expect(main).toMatch(/import "\.\.\/kit\.css";/);
    const imports = FILES.filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/from "([^"]+)"|^import "([^"]+)"/gm)].map((m) => m[1] ?? m[2]!));
    expect(imports.filter((i) => /\/(App|Home|styles\.css|main)(\.js)?$/.test(i) && i.startsWith(".."))).toEqual([]);
  });
});
