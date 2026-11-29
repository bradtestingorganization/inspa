import { CriticFindingSchema } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import type { LoadedCheckRules } from "../guardrails/rules.js";
import { CLOSE_COLOR_DISTANCE, reviewDesignSystem } from "./design-system.js";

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

  it("only advises on a raw colour whose nearest token is far off, and never tells the agent to use it", () => {
    // #00ff00 against a red: "use the token --color-danger" would tell the agent to paint a green thing red.
    const far = reviewDesignSystem(step('style={{ color: "#00ff00" }}'));
    expect(far).toEqual([expect.objectContaining({ critic: "design-system", severity: "advice", rule: "raw-color", line: 2 })]);
    expect(far[0]!.message).toContain("no close token");
    expect(far[0]!.message).toContain("--color-danger");
    expect(far[0]!.message).not.toContain("use the token");
    expect(CriticFindingSchema.safeParse(far[0]).success).toBe(true);
  });

  it("draws the line at CLOSE_COLOR_DISTANCE from the token", () => {
    // --color-danger is #b42318 (180, 35, 24); move only red, to the threshold and one step past it.
    const hex = (r: number) => `#${r.toString(16).padStart(2, "0")}2318`;
    const inside = reviewDesignSystem(step(`style={{ color: "${hex(180 + CLOSE_COLOR_DISTANCE)}" }}`));
    expect(inside).toEqual([expect.objectContaining({ severity: "blocking", rule: "raw-color" })]);
    expect(inside[0]!.message).toContain("use the token --color-danger");
    const outside = reviewDesignSystem(step(`style={{ color: "${hex(180 - CLOSE_COLOR_DISTANCE - 1)}" }}`));
    expect(outside).toEqual([expect.objectContaining({ severity: "advice", rule: "raw-color" })]);
    expect(outside[0]!.message).toContain("no close token");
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

  it("drops values marked intentional inline (inspa-ignore-next-line, inspa-ignore-line)", () => {
    const file = "src/Pill.tsx";
    const edit = (lines: string) => ({
      frames: [],
      diff: { before: { [file]: BEFORE }, after: { [file]: BEFORE.replace('  return <span className="pill">Overdue</span>;', lines) } },
      project: { tokens },
    });
    const red = '  return <span className="pill" style={{ color: "#d92d20" }}>Overdue</span>;';
    expect(reviewDesignSystem(edit(`  // inspa-ignore-next-line color: brand red\n${red}`))).toEqual([]);
    expect(reviewDesignSystem(edit(`${red} /* inspa-ignore-line */`))).toEqual([]);
    // An exception for another kind leaves the colour finding in place.
    expect(reviewDesignSystem(edit(`  // inspa-ignore-next-line spacing\n${red}`))).toEqual([
      expect.objectContaining({ severity: "blocking", rule: "raw-color", line: 3 }),
    ]);
  });

  it("applies the team rules it is given (ignored folders, kinds turned off, allowed values) without changing severity", () => {
    const team = (rules: Partial<LoadedCheckRules["rules"]>): LoadedCheckRules => ({
      rules: { rules: {}, ignore: [], allow: [], ...rules },
      root: "/project",
      file: "/project/inspa.config.json",
      dir: "/project",
      errors: [],
    });
    const red = step('style={{ color: "#d92d20" }}');
    expect(reviewDesignSystem(red)).toEqual([expect.objectContaining({ severity: "blocking" })]);
    expect(reviewDesignSystem(red, { checkRules: team({ rules: { color: "off" } }) })).toEqual([]);
    expect(reviewDesignSystem(red, { checkRules: team({ ignore: ["src"] }) })).toEqual([]);
    expect(reviewDesignSystem(red, { checkRules: team({ allow: [{ kind: "color", value: "#D92D20" }] }) })).toEqual([]);
    // "warn" is the level the team set for its own check; the critic still blocks a value with an exact token.
    const spacing = step('style={{ padding: "12px" }}');
    expect(reviewDesignSystem(spacing, { checkRules: team({ rules: { spacing: "warn" } }) })).toEqual([
      expect.objectContaining({ severity: "blocking", rule: "raw-spacing" }),
    ]);
  });
});
