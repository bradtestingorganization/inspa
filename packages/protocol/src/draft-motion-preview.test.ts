import { describe, expect, it } from "vitest";
import { draftMotionPreviewCss } from "./draft-motion-preview.js";

describe("draftMotionPreviewCss (#1600)", () => {
  it("previews a draft button's hover colour and 150 ms transition", () => {
    const css = draftMotionPreviewCss({
      btn: {
        transition: [{ property: "background-color", durationMs: 150, easing: "ease-out", delayMs: 0 }],
        states: { hover: [{ prop: "background-color", value: "var(--accent)" }], active: [{ prop: "transform", value: "scale(0.97)" }] },
      },
    });
    expect(css).toBe(
      [
        '[data-layer="btn"] { transition: background-color 150ms ease-out; }',
        '[data-layer="btn"]:hover { background-color: var(--accent) !important; }',
        '[data-layer="btn"]:active { transform: scale(0.97) !important; }',
      ].join("\n"),
    );
  });

  it("writes focus-visible and a delay, leaves enter to Replay", () => {
    const css = draftMotionPreviewCss({
      a: {
        transition: [{ property: "opacity", durationMs: 200, easing: "cubic-bezier(0.2, 0, 0, 1)", delayMs: 40 }],
        states: { focusVisible: [{ prop: "outline", value: "2px solid var(--sel)" }], enter: [{ prop: "opacity", value: "0" }] },
      },
    });
    expect(css).toContain('[data-layer="a"] { transition: opacity 200ms cubic-bezier(0.2, 0, 0, 1) 40ms; }');
    expect(css).toContain('[data-layer="a"]:focus-visible { outline: 2px solid var(--sel) !important; }');
    expect(css).not.toContain("opacity: 0");
  });

  it("drops anything that could escape the rule, and empty input", () => {
    expect(draftMotionPreviewCss(null)).toBe("");
    expect(draftMotionPreviewCss({})).toBe("");
    const css = draftMotionPreviewCss({
      'x"]{}': { states: { hover: [{ prop: "color", value: "red" }] } },
      ok: {
        transition: [{ property: "color;}", durationMs: 1, easing: "ease" }],
        states: {
          hover: [
            { prop: "color", value: "red} body{display:none" },
            { prop: "BAD", value: "1" },
            { prop: "color", value: "" },
          ],
        },
      },
    });
    expect(css).toBe("");
  });
});
