import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseTokenValueEdit,
  setTokenValue,
  setTokenValueInCss,
  tokenValueFile,
  TokenValueError,
  tokenValueInCss,
  tokenValueStepDetail,
  tokenValueStepPrompt,
} from "./token-value.js";

const CSS = `/* Tokens: --color-primary: #000; in a comment */
:root {
  /* Colors */
  --color-primary: #2563eb;
  --color-ink: rgb(14 15 18); /* body text */
  --color-link: var(--color-primary);
  --shadow: 0 1px 2px rgba(0, 0, 0, 0.2);

  /* Spacing */
  --space-4: 16px;
  --space-lg: 1.5rem !important;
  --font-sans: "a;b", ui-sans-serif;
}

:root[data-theme="dark"] {
  --color-primary: #60a5fa;
}
`;

/** Lines that differ between two texts (same line count). */
function changedLines(a: string, b: string): string[] {
  const x = a.split("\n");
  const y = b.split("\n");
  expect(y.length).toBe(x.length);
  return y.filter((l, i) => l !== x[i]);
}

describe("setTokenValueInCss", () => {
  it("replaces a hex colour on exactly one line, in the base :root (not the dark theme or the comment)", () => {
    const out = setTokenValueInCss(CSS, "--color-primary", "#ff3366");
    expect(changedLines(CSS, out)).toEqual(["  --color-primary: #ff3366;"]);
    expect(out).toContain("--color-primary: #60a5fa;");
    expect(out.startsWith("/* Tokens: --color-primary: #000; in a comment */")).toBe(true);
  });

  it("replaces an rgb() value and keeps the trailing comment", () => {
    const out = setTokenValueInCss(CSS, "--color-ink", "rgb(255 0 0)");
    expect(changedLines(CSS, out)).toEqual(["  --color-ink: rgb(255 0 0); /* body text */"]);
  });

  it("replaces px and rem lengths, keeping !important", () => {
    expect(changedLines(CSS, setTokenValueInCss(CSS, "--space-4", "20px"))).toEqual(["  --space-4: 20px;"]);
    expect(changedLines(CSS, setTokenValueInCss(CSS, "--space-lg", "2rem"))).toEqual(["  --space-lg: 2rem !important;"]);
  });

  it("edits a token that refers to another token, and leaves the referring token alone when editing the target", () => {
    expect(changedLines(CSS, setTokenValueInCss(CSS, "--color-link", "#111111"))).toEqual(["  --color-link: #111111;"]);
    const out = setTokenValueInCss(CSS, "--color-primary", "var(--color-ink)");
    expect(changedLines(CSS, out)).toEqual(["  --color-primary: var(--color-ink);"]);
    expect(out).toContain("--color-link: var(--color-primary);");
  });

  it("handles values with parentheses, commas and quoted semicolons", () => {
    expect(changedLines(CSS, setTokenValueInCss(CSS, "--shadow", "none"))).toEqual(["  --shadow: none;"]);
    expect(tokenValueInCss(CSS, "--font-sans")).toBe('"a;b", ui-sans-serif');
    expect(changedLines(CSS, setTokenValueInCss(CSS, "--font-sans", "serif"))).toEqual(["  --font-sans: serif;"]);
  });

  it("doesn't match a longer name that shares the prefix", () => {
    const css = ":root {\n  --space-40: 160px;\n  --space-4: 16px;\n}\n";
    expect(changedLines(css, setTokenValueInCss(css, "--space-4", "18px"))).toEqual(["  --space-4: 18px;"]);
  });

  it("falls back to a declaration outside :root, and handles a last declaration without ;", () => {
    const css = "html {\n  --radius: 4px\n}\n";
    expect(setTokenValueInCss(css, "--radius", "8px")).toBe("html {\n  --radius: 8px\n}\n");
  });

  it("throws not-found for a token the file doesn't declare (or only mentions in a comment)", () => {
    expect(() => setTokenValueInCss(CSS, "--color-missing", "#fff")).toThrow(TokenValueError);
    try {
      setTokenValueInCss("/* --x: 1px; */ :root { --y: 2px; }", "--x", "3px");
    } catch (e) {
      expect((e as TokenValueError).reason).toBe("not-found");
    }
    expect(tokenValueInCss(CSS, "--color-missing")).toBeNull();
  });
});

describe("parseTokenValueEdit", () => {
  it("accepts a name and value, rejects bad ones as invalid", () => {
    expect(parseTokenValueEdit({ name: "--color-primary", value: " #fff " })).toEqual({ name: "--color-primary", value: "#fff" });
    for (const bad of [
      { name: "color", value: "#fff" },
      { name: "--x", value: "" },
      { name: "--x", value: "red; --y: 1" },
      { name: "--x", value: "var(--x)" },
    ]) {
      expect(() => parseTokenValueEdit(bad)).toThrow(expect.objectContaining({ reason: "invalid" }));
    }
  });
});

describe("setTokenValue (files)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  function project(files: Record<string, string>): string {
    const root = mkdtempSync(path.join(tmpdir(), "inspa-token-value-"));
    dirs.push(root);
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), text);
    }
    return root;
  }

  it("writes the new value into the CSS tokens file, one line changed", async () => {
    const root = project({ "tokens.css": CSS });
    const r = await setTokenValue(root, { name: "--color-primary", value: "#ff3366" });
    expect(r).toEqual({ name: "--color-primary", value: "#ff3366", previous: "#2563eb", tokensFile: "tokens.css" });
    expect(changedLines(CSS, readFileSync(path.join(root, "tokens.css"), "utf8"))).toEqual(["  --color-primary: #ff3366;"]);
    expect(tokenValueStepPrompt(r)).toBe("Changed token primary");
    expect(tokenValueStepDetail(r)).toEqual({ tokens: ["--color-primary"], before: "#2563eb", after: "#ff3366" });
  });

  it("writes back to a Next.js app/globals.css, the base :root value only (#1217)", async () => {
    const globals =
      '@import "tailwindcss";\n\n:root {\n  --background: #ffffff;\n  --foreground: #171717;\n}\n\n' +
      "@theme inline {\n  --color-background: var(--background);\n}\n\n" +
      "@media (prefers-color-scheme: dark) {\n  :root {\n    --background: #0a0a0a;\n  }\n}\n";
    const root = project({ "app/globals.css": globals });
    expect(tokenValueFile(root, "--background")).toBe("app/globals.css");
    const r = await setTokenValue(root, { name: "--background", value: "#fdfdfd" });
    expect(r).toEqual({ name: "--background", value: "#fdfdfd", previous: "#ffffff", tokensFile: "app/globals.css" });
    expect(changedLines(globals, readFileSync(path.join(root, "app/globals.css"), "utf8"))).toEqual(["  --background: #fdfdfd;"]);
  });

  it("refuses a token defined outside a CSS tokens file, and an unknown token", async () => {
    const root = project({ "tokens.json": JSON.stringify({ color: { brand: "#123456" } }) });
    const name = (await import("../context.js")).discoverTokens(root).tokens[0]!.name;
    expect(() => tokenValueFile(root, name)).toThrow(expect.objectContaining({ reason: "not-css" }));
    await expect(setTokenValue(root, { name: "--nope", value: "1px" })).rejects.toMatchObject({ reason: "not-found" });
  });
});
