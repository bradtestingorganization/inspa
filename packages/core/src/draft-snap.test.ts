/** DX-10 (#1538): Make it real snaps a draft's near-token values onto the tokens and lists the rest. */
import { describe, expect, it } from "vitest";
import { deltaE, snapDraftToTokens, SNAP_DELTA_E } from "./draft-snap.js";
import { checkDiff } from "./guardrails/offSystem.js";

const TOKENS = [
  { name: "--brand-500", value: "#4f46e5" },
  { name: "--color-ink", value: "#1c1b18" },
  { name: "--space-2", value: "8px" },
  { name: "--space-4", value: "16px" },
  { name: "--radius-md", value: "8px" },
  { name: "--radius-lg", value: "16px" },
  { name: "--font-size-sm", value: "14px" },
  { name: "--font-size-md", value: "16px" },
];

describe("deltaE", () => {
  it("is 0 for the same colour and large for far ones", () => {
    expect(deltaE([79, 70, 229], [79, 70, 229])).toBe(0);
    expect(deltaE([0, 0, 0], [255, 255, 255])).toBeCloseTo(100, 0);
  });
});

describe("snapDraftToTokens", () => {
  it("snaps a colour within ΔE 2 onto the token and leaves a far one, listed", () => {
    // #5047e6 is one step off --brand-500; #ff3366 is nowhere near a token.
    expect(deltaE([0x50, 0x47, 0xe6], [0x4f, 0x46, 0xe5])).toBeLessThanOrEqual(SNAP_DELTA_E);
    const r = snapDraftToTokens(
      { "A.tsx": 'export const A = () => (\n  <div style={{ color: "#5047e6", background: "#ff3366" }} />\n);\n' },
      TOKENS,
    );
    expect(r.files["A.tsx"]).toContain('color: "var(--brand-500)"');
    expect(r.files["A.tsx"]).toContain('background: "#ff3366"');
    expect(r.snapped).toEqual([expect.objectContaining({ file: "A.tsx", line: 2, kind: "color", value: "#5047e6", token: "--brand-500" })]);
    expect(r.left).toEqual([expect.objectContaining({ file: "A.tsx", line: 2, kind: "color", value: "#ff3366" })]);
  });

  it("snaps lengths within 2 px onto their own scale, quoting a unitless JSX number", () => {
    const r = snapDraftToTokens(
      { "A.tsx": 'export const A = () => <div style={{ padding: "7px", borderRadius: 15, fontSize: "15px" }} />;\n' },
      TOKENS,
    );
    expect(r.files["A.tsx"]).toBe(
      'export const A = () => <div style={{ padding: "var(--space-2)", borderRadius: "var(--radius-lg)", fontSize: "var(--font-size-sm)" }} />;\n',
    );
    expect(r.left).toEqual([]);
    expect(r.snapped.map((s) => s.token).sort()).toEqual(["--font-size-sm", "--radius-lg", "--space-2"]);
  });

  it("leaves a length more than 2 px from every token of its scale", () => {
    const r = snapDraftToTokens({ "A.css": ".a { padding: 12px; }\n" }, TOKENS);
    expect(r.files["A.css"]).toBe(".a { padding: 12px; }\n");
    expect(r.left).toEqual([expect.objectContaining({ kind: "spacing", value: "12px", line: 1 })]);
  });

  it("never snaps a translucent colour onto an opaque token", () => {
    const r = snapDraftToTokens({ "A.css": ".a { color: rgba(79, 70, 229, 0.5); }\n" }, TOKENS);
    expect(r.snapped).toEqual([]);
    expect(r.left).toHaveLength(1);
  });

  it("leaves 0 off-token values in the check pass once everything was close enough", () => {
    const files = {
      "A.tsx": 'export const A = () => (\n  <div style={{ color: "#1d1b18", padding: "9px", borderRadius: "7px" }}>\n    <p style={{ background: "#4e46e5" }} />\n  </div>\n);\n',
      "A.module.css": ".card { padding: 15px; color: #4f46e4; }\n",
    };
    const before = checkDiff({ before: {}, after: files, tokens: TOKENS });
    expect(before.length).toBeGreaterThan(0);
    const r = snapDraftToTokens(files, TOKENS);
    expect(r.left).toEqual([]);
    expect(checkDiff({ before: {}, after: r.files, tokens: TOKENS })).toEqual([]);
  });

  it("with no tokens lists every off-token value and changes nothing", () => {
    const files = { "A.css": ".a { color: #123456; }\n" };
    const r = snapDraftToTokens(files, []);
    expect(r.files).toEqual(files);
    expect(r.snapped).toEqual([]);
  });
});

describe("snapDraftToTokens on a line with the same value twice", () => {
  it("snaps each occurrence onto the scale of the property it is written under", () => {
    // 15px is 1 px from --space-4 but 1 px from --font-size-sm too: both snap, each onto its own scale.
    const r = snapDraftToTokens({ "A.tsx": 'export const A = () => <p style={{ fontSize: "15px", padding: "15px" }} />;\n' }, TOKENS);
    expect(r.files["A.tsx"]).toBe('export const A = () => <p style={{ fontSize: "var(--font-size-sm)", padding: "var(--space-4)" }} />;\n');
  });

  it("a far value on the same line as a near one keeps its place", () => {
    const r = snapDraftToTokens({ "A.css": ".a { padding: 12px; margin: 12px 9px; }\n" }, TOKENS);
    expect(r.files["A.css"]).toBe(".a { padding: 12px; margin: 12px var(--space-2); }\n");
  });
});
