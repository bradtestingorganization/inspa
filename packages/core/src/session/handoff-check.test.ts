// RN-12 summed per hand-off (#444): the PR body says the hand-off's on-system share (counts added up, never shares
// averaged), how many checked steps landed marked, and each checked step's own line.
import { describe, expect, it } from "vitest";
import { onSystemLines, sessionPrBody, stepCheckLine } from "./handoff.js";

const base = {
  name: "S",
  excluded: [],
  shots: [],
  branch: "inspa/s",
  screenshots: [],
  screenshotsSkipped: "none",
  designCheck: { error: "n/a" },
} as unknown as Parameters<typeof sessionPrBody>[0];

describe("on-system score per hand-off (#444, RN-12)", () => {
  it("sums the checked steps' counts and marks the steps that need a look", () => {
    const body = sessionPrBody({
      ...base,
      steps: [
        {
          n: 1,
          kind: "prompt",
          text: "tint overdue rows",
          files: ["src/A.tsx"],
          check: { score: { tokens: 3, components: 1, raw: 0, share: 1 }, marked: false },
        },
        { n: 2, kind: "prompt", text: "louder pill", files: ["src/B.tsx"], check: { score: { tokens: 0, components: 0, raw: 1, share: 0 }, marked: true } },
        { n: 3, kind: "inspector", text: "padding 16px", files: ["src/A.tsx"] },
      ],
    });
    // 4 of 5 values, not the average of 100% and 0%.
    expect(body).toContain(
      "**On-system:** 80% (4 of 5 changed values use the design system's tokens or components) · 2 checked steps · 1 step landed marked: needs a look",
    );
    expect(body.indexOf("**On-system:**")).toBeLessThan(body.indexOf("## Steps"));
    expect(body).toContain("1. tint overdue rows\n   - Check: on-system 100%\n");
    expect(body).toContain("2. louder pill\n   - Check: needs a look · on-system 0%\n");
    expect(body).toContain("3. padding 16px\n   - Files: `src/A.tsx`");
  });

  it("says nothing when no step was checked, and handles a step with nothing to score", () => {
    expect(sessionPrBody({ ...base, steps: [{ n: 1, kind: "prompt", text: "x", files: [] }] })).not.toContain("On-system");
    expect(onSystemLines([{ check: { score: { tokens: 0, components: 0, raw: 0 }, marked: false } }])).toEqual([
      "**On-system:** no changed values to score · 1 checked step",
      "",
    ]);
    expect(stepCheckLine({ check: { score: { tokens: 0, components: 0, raw: 0 }, marked: false } })).toBe("checked");
    expect(stepCheckLine({})).toBeUndefined();
  });
});
