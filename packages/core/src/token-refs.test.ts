import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findTokenRefs, refsInText } from "./token-refs.js";

describe("token references (#356)", () => {
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "inspa-token-refs-"));
    mkdirSync(join(root, "src/components"), { recursive: true });
    mkdirSync(join(root, "node_modules/x"), { recursive: true });
    writeFileSync(join(root, "src/tokens.css"), ":root {\n  --color-accent: #2b59ff;\n  --color-accent-hover: #1f47e0;\n}\n");
    writeFileSync(
      join(root, "src/components/Button.css"),
      ".btn {\n  background: var(--color-accent);\n}\n.btn:hover {\n  background: var(--color-accent-hover);\n}\n",
    );
    writeFileSync(join(root, "src/App.tsx"), 'const s = { color: "var(--color-accent)" };\n');
    writeFileSync(join(root, "node_modules/x/a.css"), "a { color: var(--color-accent); }\n");
    writeFileSync(join(root, "package.json"), '{ "name": "--color-accent" }\n');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("lists uses first, then the declaration, with line numbers; skips longer names and node_modules", () => {
    const { refs, truncated } = findTokenRefs(root, "--color-accent");
    expect(truncated).toBe(false);
    expect(refs.map((r) => `${r.file}:${r.line}`)).toEqual(["src/App.tsx:1", "src/components/Button.css:2", "src/tokens.css:2"]);
    expect(refs[1]!.text).toBe("background: var(--color-accent);");
    expect(refs[2]!.definition).toBe(true);
    expect(refs[0]!.definition).toBeUndefined();
  });

  it("caps the list and rejects odd names", () => {
    expect(findTokenRefs(root, "--color-accent", 1)).toEqual({ refs: [expect.objectContaining({ file: "src/App.tsx" })], truncated: true });
    expect(findTokenRefs(root, "a b").refs).toEqual([]);
  });

  it("matches JSON-style token names too", () => {
    expect(refsInText('{\n  "color-accent": "#2b59ff"\n}', "color-accent", "t.json")).toEqual([
      { file: "t.json", line: 2, text: '"color-accent": "#2b59ff"', definition: true },
    ]);
  });
});
