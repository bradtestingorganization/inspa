/**
 * Drafts read tokens from TK-1's one model (#1751; master doc › PM-Specs-DX DX-10, PM-Specs-TK): Make it real's snap
 * and the draft scene's token choices take `readTokenModel`'s entries (the `GET /api/tokens/model` reply), per mode,
 * and name an alias the repo uses rather than the token it points to. One case per TK fixture format.
 */
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { SceneJson } from "@inspa/protocol";
import { discoverTokens, loadConfig } from "./context.js";
import { snapSceneToTokens, tokenChoices } from "./draft-scene-tokens.js";
import { cssModeAt, deltaE, type ModelToken, SNAP_DELTA_E, snapDraftToTokens, tokensForMode } from "./draft-snap.js";
import { checkDiff, parseColor } from "./guardrails/offSystem.js";
import { readTokenModel } from "./token-model.js";

const FIXTURES = fileURLToPath(new URL("../../../e2e/fixtures/", import.meta.url));
const hex = (s: string) => `#${s}`;

/** The TK fixtures' palette (Tidewater): base and dark values of the two brand colours. */
const BRAND_500 = hex("3b5bdb");
const BRAND_500_DARK = hex("748ffc");
const BRAND_600 = hex("2f4ac0");
const BRAND_600_DARK = hex("91a7ff");
/** One step off each: within ΔE 2 of the value in its own mode, nowhere near any value of the other mode. */
const NEAR_500 = hex("3c5cdb");
const NEAR_500_DARK = hex("758ffc");

const MODEL: ModelToken[] = [
  { name: "--color-brand-500", values: { base: BRAND_500, dark: BRAND_500_DARK } },
  { name: "--color-brand-600", values: { base: BRAND_600, dark: BRAND_600_DARK } },
  { name: "--color-accent", values: { base: "var(--color-brand-600)" } },
  { name: "--button-bg", values: { base: "{color.accent}" } },
  { name: "--space-gutter", values: { base: "1.5rem" } },
  { name: "--radius-card", values: { base: "0.75rem" } },
];

describe("tokensForMode", () => {
  it("reads each token's value in the mode, inheriting base, and resolves an alias through its target's value in that mode", () => {
    const dark = Object.fromEntries(tokensForMode(MODEL, "dark").map((t) => [t.name, [t.value, t.depth]]));
    expect(dark["--color-brand-500"]).toEqual([BRAND_500_DARK, 0]);
    // --color-accent sets no dark value: it points at brand-600, whose dark value it takes.
    expect(dark["--color-accent"]).toEqual([BRAND_600_DARK, 1]);
    expect(dark["--button-bg"]).toEqual([BRAND_600_DARK, 2]);
    expect(dark["--space-gutter"]).toEqual(["1.5rem", 0]);
    expect(tokensForMode(MODEL).find((t) => t.name === "--button-bg")!.value).toBe(BRAND_600);
  });

  it("still reads a plain { name, value } list, resolving a var() value within it", () => {
    const list = tokensForMode([
      { name: "--a", value: BRAND_500 },
      { name: "--b", value: "var(--a)" },
    ]);
    expect(list).toEqual([
      { name: "--a", value: BRAND_500, depth: 0, uses: 0 },
      { name: "--b", value: BRAND_500, depth: 1, uses: 0 },
    ]);
  });
});

describe("cssModeAt", () => {
  it("puts a theme selector's block, a prefers-color-scheme block and nested rules in that mode", () => {
    const css = [
      ".card { color: red; }",
      ".dark .card { color: red; }",
      '[data-theme="dark"] .card, [data-theme="dark"] .row { color: red; }',
      "@media (prefers-color-scheme: dark) { .card { color: red; } }",
      ":global(.dark) .x { color: red; }",
      ".a .dark { color: red; }",
    ].join("\n");
    const at = cssModeAt(css);
    const modes = css.split("\n").map((line, i) => at(css.split("\n").slice(0, i).join("\n").length + (i ? 1 : 0) + line.indexOf("red")));
    expect(modes).toEqual(["base", "dark", "dark", "dark", "dark", "base"]);
  });
});

describe("snapDraftToTokens on TK-1's model", () => {
  it("snaps a dark block's value onto the token's dark value, and a base one onto its base value", () => {
    expect(deltaE(parseColor(NEAR_500_DARK)!, parseColor(BRAND_500_DARK)!)).toBeLessThanOrEqual(SNAP_DELTA_E);
    const css = `.card {\n  color: ${NEAR_500};\n}\n.dark .card {\n  color: ${NEAR_500_DARK};\n}\n`;
    const r = snapDraftToTokens({ "A.css": css }, MODEL);
    expect(r.left).toEqual([]);
    expect(r.snapped.map((s) => [s.line, s.value, s.token])).toEqual([
      [2, NEAR_500, "--color-brand-500"],
      [5, NEAR_500_DARK, "--color-brand-500"],
    ]);
    expect(r.files["A.css"]).toBe(".card {\n  color: var(--color-brand-500);\n}\n.dark .card {\n  color: var(--color-brand-500);\n}\n");
  });

  it("without modes, the dark value is off-token and listed, not snapped onto a base value", () => {
    const flat = MODEL.map((t) => ({ name: t.name, value: t.values.base! }));
    const r = snapDraftToTokens({ "A.css": `.dark .card {\n  color: ${NEAR_500_DARK};\n}\n` }, flat);
    expect(r.snapped).toEqual([]);
    expect(r.left.map((f) => f.value)).toEqual([NEAR_500_DARK]);
  });

  it("a draft drawn in dark mode snaps its JSX values onto the dark values", () => {
    const r = snapDraftToTokens({ "A.tsx": `export const A = () => <p style={{ color: "${NEAR_500_DARK}" }} />;\n` }, MODEL, { mode: "dark" });
    expect(r.files["A.tsx"]).toContain('color: "var(--color-brand-500)"');
  });

  it("a value matching an alias's resolved value snaps to the alias, not its target, in each mode", () => {
    const css = `.link {\n  color: ${BRAND_600};\n}\n.dark .link {\n  color: ${BRAND_600_DARK};\n}\n`;
    const r = snapDraftToTokens({ "A.css": css }, MODEL);
    // No usages: the longer chain wins (--button-bg → --color-accent → --color-brand-600).
    expect(r.snapped.map((s) => s.token)).toEqual(["--button-bg", "--button-bg"]);
    // With usages, the alias the repo uses more.
    const used = MODEL.map((t) => (t.name === "--color-accent" ? { ...t, usages: [1, 2, 3] } : t.name === "--button-bg" ? { ...t, usages: [1] } : t));
    expect(snapDraftToTokens({ "A.css": css }, used).snapped.map((s) => s.token)).toEqual(["--color-accent", "--color-accent"]);
    // Even a target the repo uses a lot loses to an alias of it.
    const target = used.map((t) => (t.name === "--color-brand-600" ? { ...t, usages: Array(9).fill(0) } : t));
    expect(snapDraftToTokens({ "A.css": css }, target).snapped.map((s) => s.token)).toEqual(["--color-accent", "--color-accent"]);
  });
});

describe.each([
  ["Tailwind v4", "tokens-tailwind4"],
  ["CSS variables", "tokens-cssvars"],
  ["token JSON", "tokens-json"],
])("a draft made real on the %s fixture", (_format, fixture) => {
  const root = `${FIXTURES}${fixture}`;
  const model = readTokenModel(root, { usages: true });
  const spacing = model.find((t) => /^--spac(e|ing)-gutter$/.test(t.name))!.name;

  it("snaps base, dark, alias and length values onto TK-1's tokens: 0 off-token values in the check pass", () => {
    const take = [
      "export default function Draft() {",
      `  return <main className="plans" style={{ color: "${NEAR_500}", padding: "23px", borderRadius: 13 }}>Plans</main>;`,
      "}",
      "",
    ].join("\n");
    const css = [
      ".plans a {",
      `  color: ${BRAND_600};`,
      "}",
      ".dark .plans {",
      `  color: ${NEAR_500_DARK};`,
      `  border-color: ${BRAND_600_DARK};`,
      "}",
      "",
    ].join("\n");
    const r = snapDraftToTokens({ "A.tsx": take, "A.css": css }, model);
    expect(r.left).toEqual([]);
    expect(r.snapped.map((s) => `${s.file}:${s.line} ${s.value} ${s.token}`).sort()).toEqual(
      [
        `A.css:2 ${BRAND_600} --color-accent`,
        `A.css:5 ${NEAR_500_DARK} --color-brand-500`,
        `A.css:6 ${BRAND_600_DARK} --color-accent`,
        `A.tsx:2 ${NEAR_500} --color-brand-500`,
        `A.tsx:2 23px ${spacing}`,
        "A.tsx:2 13 --radius-card",
      ].sort(),
    );
    // The hand-off's check pass reads the project's tokens its own way (discoverTokens): nothing off-token is left.
    const tokens = discoverTokens(root, loadConfig(root)).tokens;
    const found = checkDiff({ before: {}, after: r.files, tokens }).filter((f) => ["color", "spacing", "font-size", "radius"].includes(f.kind));
    expect(found).toEqual([]);
  });

  it("lists each value it could not snap", () => {
    const far = hex("e01e5a");
    const r = snapDraftToTokens({ "A.css": `.dark .x {\n  color: ${far};\n}\n` }, model);
    expect(r.left.map((f) => `${f.file}:${f.line} ${f.kind} ${f.value}`)).toEqual([`A.css:2 color ${far}`]);
    expect(r.files["A.css"]).toContain(far);
  });

  it("the draft scene offers and snaps to the model's tokens in the draft's mode", () => {
    const scene: SceneJson = {
      version: 1,
      layers: [
        {
          id: "f",
          kind: "frame",
          parent: null,
          box: { x: 0, y: 0, w: 100, h: 100 },
          style: { fill: { value: NEAR_500_DARK }, stroke: { value: BRAND_600_DARK } },
        },
      ] as SceneJson["layers"],
    };
    const dark = snapSceneToTokens(scene, model, { mode: "dark" });
    expect(dark.left).toEqual([]);
    expect(dark.snapped.map((s) => [s.field, s.nearest.token])).toEqual([
      ["style.fill", "--color-brand-500"],
      ["style.stroke", "--color-accent"],
    ]);
    // In base, the dark values are far from every token: listed, not snapped.
    expect(snapSceneToTokens(scene, model).left.map((o) => o.value)).toEqual([NEAR_500_DARK, BRAND_600_DARK]);
    const choices = tokenChoices(model, "color", undefined, { mode: "dark" });
    expect(choices.find((c) => c.label === "color-accent")?.value).toBe(BRAND_600_DARK);
  });
});
