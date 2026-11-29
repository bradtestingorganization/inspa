import { CriticFindingSchema } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { reviewDesignSystem } from "./design-system.js";

const BEFORE = `export function Pill() {
  return <span className="pill">Overdue</span>;
}
`;
const tokens = [
  { name: "--color-danger", value: "#b42318" },
  { name: "--space-3", value: "12px" },
  { name: "--font-size-sm", value: "13px" },
  { name: "--font-size-md", value: "14px" },
];
const step = (line: string, file = "src/Pill.tsx") => ({
  frames: [],
  diff: { before: { [file]: BEFORE }, after: { [file]: BEFORE.replace('<span className="pill">', `<span className="pill" ${line}>`) } },
  project: { tokens },
});

describe("design-system critic (#455)", () => {
  it("blocks a raw colour on a changed line when the project has a token for it", () => {
    const findings = reviewDesignSystem(step('style={{ color: "#d92d20" }}'));
    expect(findings).toEqual([expect.objectContaining({ critic: "design-system", severity: "blocking", rule: "raw-color", file: "src/Pill.tsx", line: 2 })]);
    expect(findings[0]!.message).toContain("#d92d20");
    expect(findings[0]!.message).toContain("--color-danger");
    for (const f of findings) expect(CriticFindingSchema.safeParse(f).success).toBe(true);
  });

  it("blocks a px value that is exactly a token, and only advises on one with no token equivalent", () => {
    const exact = reviewDesignSystem(step('style={{ padding: "12px" }}'));
    expect(exact).toEqual([expect.objectContaining({ severity: "blocking", rule: "raw-spacing" })]);
    expect(exact[0]!.message).toContain("--space-3");
    const none = reviewDesignSystem(step('style={{ padding: "13px" }}'));
    expect(none).toEqual([expect.objectContaining({ severity: "advice", rule: "raw-spacing" })]);
  });

  it("only advises on a raw colour when the project has no tokens", () => {
    const s = step('style={{ color: "#d92d20" }}');
    expect(reviewDesignSystem({ ...s, project: {} })).toEqual([expect.objectContaining({ severity: "advice", rule: "raw-color" })]);
  });

  it("leaves unchanged lines, values the house rules allow, and drafts (advice) alone", () => {
    expect(reviewDesignSystem({ frames: [], diff: { before: { "src/Pill.tsx": BEFORE }, after: { "src/Pill.tsx": BEFORE } }, project: { tokens } })).toEqual(
      [],
    );
    const allowed = step('style={{ padding: "12px" }}');
    expect(reviewDesignSystem({ ...allowed, project: { tokens, allow: ["12px"] } })).toEqual([]);
    const draft = reviewDesignSystem(step('style={{ color: "#d92d20" }}', "inspa/drafts/pill/Pill.tsx"));
    expect(draft).toEqual([expect.objectContaining({ severity: "advice" })]);
  });

  it("blocks a raw element where the design system has a component for it", () => {
    const before = `export function Bar() {\n  return <div />;\n}\n`;
    const after = `export function Bar() {\n  return <div><button onClick={go}>Pay</button></div>;\n}\n`;
    const findings = reviewDesignSystem({
      frames: [],
      diff: { before: { "src/Bar.tsx": before }, after: { "src/Bar.tsx": after } },
      project: { components: [{ name: "Button", file: "src/components/Button.tsx" }] },
    });
    expect(findings).toEqual([expect.objectContaining({ severity: "blocking", rule: "rebuilt-component", line: 2 })]);
    expect(findings[0]!.message).toContain("<Button>");
  });
});
