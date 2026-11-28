import { describe, expect, it } from "vitest";
import { contrastFindingText } from "./contrast.js";
import { checkContrastDiff } from "./contrastDiff.js";

const tokens = {
  "--color-text": "#1a1a1a",
  "--color-muted": "#aaaaaa",
  "--color-surface": "#ffffff",
  "--color-ink": "var(--color-text)",
};

describe("checkContrastDiff (#466)", () => {
  it("reports a failing literal pair with its ratio and the nearest passing token", () => {
    const after = { "src/a.css": ".note {\n  color: #999;\n  background-color: #fff;\n}\n" };
    const out = checkContrastDiff({ before: {}, after, tokens });
    expect(out).toEqual([
      {
        file: "src/a.css",
        line: 2,
        foreground: "#999",
        background: "#fff",
        ratio: 2.85,
        required: 4.5,
        large: false,
        suggestion: { property: "color", token: "--color-text", ratio: 17.4 },
      },
    ]);
    expect(contrastFindingText(out[0]!)).toBe(
      "`#999` on `#fff` is 2.85:1, needs 4.5:1 → use `--color-text` for color (17.4:1)",
    );
  });

  it("passes a pair that meets AA, and uses the large-text threshold for big or bold text", () => {
    const pass = { "a.css": ".x { color: #595959; background: #ffffff; }\n" }; // 7:1
    expect(checkContrastDiff({ before: {}, after: pass })).toEqual([]);
    // #949494 on white is ~3.03:1: fails normal text, passes large (24px, or 18.66px bold).
    const big = { "a.css": ".x { color: #949494; background: #fff; font-size: 24px; }\n" };
    expect(checkContrastDiff({ before: {}, after: big })).toEqual([]);
    const bold = { "a.css": ".x { color: #949494; background: #fff; font-size: 19px; font-weight: 700; }\n" };
    expect(checkContrastDiff({ before: {}, after: bold })).toEqual([]);
    const small = { "a.css": ".x { color: #949494; background: #fff; font-size: 14px; }\n" };
    expect(checkContrastDiff({ before: {}, after: small })).toMatchObject([{ required: 4.5, large: false }]);
  });

  it("resolves token pairs through the tokens (also token → token) in a TSX style object", () => {
    const after = {
      "src/Card.tsx":
        'export const Card = () => (\n  <p style={{ color: "var(--color-muted)", backgroundColor: "var(--color-surface)" }}>Hi</p>\n);\n',
    };
    const out = checkContrastDiff({ before: {}, after, tokens });
    expect(out).toMatchObject([
      {
        file: "src/Card.tsx",
        line: 2,
        foreground: "var(--color-muted)",
        background: "var(--color-surface)",
        ratio: 2.32,
        suggestion: { property: "color", token: "--color-text" },
      },
    ]);
    const ok = { "a.css": ".x { color: var(--color-ink); background: var(--color-surface); }\n" };
    expect(checkContrastDiff({ before: {}, after: ok, tokens })).toEqual([]);
  });

  it("skips pairs it can't resolve statically instead of guessing", () => {
    const after = {
      "a.css": [
        ".a { color: var(--unknown, #999); background: #fff; }", // unknown variable
        ".b { color: #999; background: url(x.png) #fff; }", // shorthand with an image
        ".c { color: #999; background: rgba(255, 255, 255, 0.5); }", // translucent background
        ".d { color: #999; }", // no background in the rule
        ".e { color: currentColor; background: #fff; }", // keyword
      ].join("\n"),
      "B.tsx": 'export const B = () => <p style={{ color: theme.muted, background: "#fff" }} />;\n',
    };
    expect(checkContrastDiff({ before: {}, after, tokens })).toEqual([]);
    // Unknown font size: only reported when it fails even the large-text threshold.
    const unknownSize = { "a.css": ".x { color: #949494; background: #fff; font-size: var(--nope); }\n" };
    expect(checkContrastDiff({ before: {}, after: unknownSize })).toEqual([]);
    const tooLow = { "a.css": ".x { color: #bbb; background: #fff; font-size: var(--nope); }\n" };
    expect(checkContrastDiff({ before: {}, after: tooLow })).toMatchObject([{ required: 3, large: true }]);
  });

  it("only checks rules the diff touched, and not nested rules' declarations as the parent's", () => {
    const before = { "a.css": ".old { color: #999; background: #fff; }\n" };
    const after = { "a.css": ".old { color: #999; background: #fff; }\n.new { margin: 0; }\n" };
    expect(checkContrastDiff({ before, after })).toEqual([]);
    const nested = { "a.css": ".p {\n  color: #999;\n  .c { background: #fff; }\n}\n" };
    expect(checkContrastDiff({ before: {}, after: nested })).toEqual([]);
    const touched = { "a.css": ".old { color: #999; background: #fef; }\n" };
    expect(checkContrastDiff({ before, after: touched })).toHaveLength(1);
  });

  it("suggests a background token when no text token passes", () => {
    const after = { "a.css": ".x { color: #ffffff; background: #808080; }\n" }; // #222 text on #808080 is ~4:1
    const out = checkContrastDiff({ before: {}, after, tokens: { "--color-ink": "#ffffff", "--color-bg-strong": "#222222" } });
    expect(out).toMatchObject([{ suggestion: { property: "background-color", token: "--color-bg-strong" } }]);
  });
});
