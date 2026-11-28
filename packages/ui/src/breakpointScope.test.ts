import { describe, expect, it } from "vitest";
import {
  canvasWidth,
  chooseBreakpoint,
  DESKTOP_WIDTH,
  isNarrow,
  mediaQuery,
  parseScopeInfo,
  scopeLead,
  scopePrompt,
  type DeclaredBreakpoint,
} from "./breakpointScope.js";
import { designPrompt, type PendingGroup } from "./design.js";

const bp = (width: number, query: DeclaredBreakpoint["query"] = "max-width", file = "src/a.css"): DeclaredBreakpoint => ({ width, query, file });

describe("breakpoint scope (#395)", () => {
  it("is offered only when the canvas is narrower than desktop", () => {
    expect(DESKTOP_WIDTH).toBe(1280);
    expect(isNarrow(390)).toBe(true);
    expect(isNarrow(768)).toBe(true);
    expect(isNarrow(1280)).toBe(false);
    expect(isNarrow(1440)).toBe(false);
    expect(isNarrow(null)).toBe(false);
  });

  it("reads the width from the viewport preset or the active breakpoint frame", () => {
    const frames = [
      { label: "Phone", width: 390 },
      { label: "Custom", width: 600 },
    ];
    expect(canvasWidth({ bpOn: false, breakpoints: frames, active: 1, viewport: "phone" })).toBe(390);
    expect(canvasWidth({ bpOn: false, breakpoints: frames, active: 1, viewport: "tablet" })).toBe(768);
    expect(canvasWidth({ bpOn: false, breakpoints: frames, active: 1, viewport: "fit" })).toBeNull();
    expect(canvasWidth({ bpOn: true, breakpoints: frames, active: 1, viewport: "fit" })).toBe(600);
  });

  it("uses the nearest declared breakpoint that covers the width, else the width itself", () => {
    const declared = [bp(480), bp(640), bp(1024)];
    expect(chooseBreakpoint(390, declared)).toEqual({ width: 480, from: bp(480) });
    expect(chooseBreakpoint(600, declared)).toEqual({ width: 640, from: bp(640) });
    expect(chooseBreakpoint(768, declared)).toEqual({ width: 1024, from: bp(1024) });
    expect(chooseBreakpoint(1100, declared)).toEqual({ width: 1100 });
    expect(chooseBreakpoint(390, [])).toEqual({ width: 390 });
    // A mobile-first `min-width: 768px` means "below" is max-width 767px.
    expect(chooseBreakpoint(390, [bp(768, "min-width")])).toEqual({ width: 767, from: bp(768, "min-width") });
    expect(chooseBreakpoint(768, [bp(768, "min-width")])).toEqual({ width: 768 });
    expect(chooseBreakpoint(700, [bp(768, "token", "src/tokens.css")])).toEqual({ width: 768, from: bp(768, "token", "src/tokens.css") });
  });

  it("parses the server's answer, dropping malformed entries", () => {
    expect(
      parseScopeInfo({
        breakpoints: [bp(640), { width: "x", query: "max-width", file: "a" }, { width: 3, query: "aspect", file: "a" }, null],
        rule: { selector: ".card", file: "src/Card.css" },
      }),
    ).toEqual({ breakpoints: [bp(640)], rule: { selector: ".card", file: "src/Card.css" } });
    expect(parseScopeInfo(null)).toEqual({ breakpoints: [], rule: null });
  });

  it("names the History step with its scope", () => {
    expect(
      scopeLead(
        [
          { prop: "padding", value: "var(--space-2)", token: "--space-2" },
          { prop: "width", value: "200px" },
          { prop: "color", value: "red", state: "hover" },
        ],
        640,
      ),
    ).toBe("padding → --space-2, width → 200px at ≤ 640px");
    expect(mediaQuery(640)).toBe("(max-width: 640px)");
  });

  it("scopes the design prompt: @media lines, the rule line and the agent note", () => {
    const groups: PendingGroup[] = [
      {
        key: "src/layout/PageHeader.tsx:12:5|",
        src: "src/layout/PageHeader.tsx:12:5",
        component: "PageHeader",
        tag: "header",
        changes: [
          { prop: "padding", value: "var(--space-2)", token: "--space-2" },
          { prop: "background-color", value: "var(--x)", token: "--x", state: "hover" },
        ],
      },
    ];
    const out = scopePrompt(designPrompt(groups), {
      width: 390,
      rule: { selector: ".page-header", file: "src/layout/PageHeader.css" },
      changes: groups[0]!.changes,
    });
    const lines = out.split("\n");
    expect(lines[0]).toBe("padding → --space-2 at ≤ 390px");
    expect(lines).toContain("- @media (max-width: 390px) padding: var(--space-2) (token --space-2)");
    expect(lines).toContain("- :hover background-color: var(--x) (token --x)");
    expect(lines).toContain("- @media (max-width: 390px) rule: .page-header in src/layout/PageHeader.css");
    expect(lines.some((l) => /^- padding:/.test(l))).toBe(false);
    expect(out).toContain("Do not change how wider screens render.");
    const none = scopePrompt(designPrompt(groups), { width: 390, rule: null, changes: groups[0]!.changes });
    expect(none).toContain("- @media (max-width: 390px) rule: none found");
  });
});
