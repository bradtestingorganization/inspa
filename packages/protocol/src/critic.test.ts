import { describe, expect, it } from "vitest";
import { CRITIC_API_VERSION, CriticFindingSchema, CriticInputSchema, CriticReportSchema, type Critic, type CriticInput } from "./index.js";

describe("critic findings (#455)", () => {
  it("takes a source- or frame-anchored finding, severity blocking or advice", () => {
    expect(CriticFindingSchema.safeParse({ critic: "design-system", severity: "blocking", message: "Raw colour", file: "src/A.tsx", line: 3 }).success).toBe(
      true,
    );
    expect(
      CriticFindingSchema.safeParse({ critic: "accessibility", severity: "advice", message: "No name", selector: "main > button", rule: "missing-name" })
        .success,
    ).toBe(true);
    expect(CriticFindingSchema.safeParse({ critic: "copy", severity: "warn", message: "x" }).success).toBe(false);
    expect(CriticFindingSchema.safeParse({ critic: "copy", severity: "advice", message: "" }).success).toBe(false);
    expect(CriticFindingSchema.safeParse({ critic: "", severity: "advice", message: "x" }).success).toBe(false);
    expect(CriticFindingSchema.safeParse({ critic: "copy", severity: "advice", message: "x", line: 0 }).success).toBe(false);
  });

  it("takes the frames, the step's diff and the project, and the report the registry returns", () => {
    const input: CriticInput = {
      frames: [
        {
          route: "/invoices",
          states: ["Data", "Empty"],
          screenshots: [".inspa/shots/1-data-md.png"],
          dom: [{ selector: "main > button", tag: "button", role: "button", name: "", missingLabel: true, src: "src/A.tsx:4:7" }],
        },
      ],
      diff: { before: { "src/A.tsx": "a" }, after: { "src/A.tsx": "b" } },
      project: { tokens: [{ name: "--color-danger", value: "#b42318" }], styleGuide: '- Never say "click here".' },
    };
    expect(CriticInputSchema.safeParse(input).success).toBe(true);
    expect(CriticInputSchema.safeParse({ frames: [], diff: { before: {}, after: {} } }).success).toBe(true);
    expect(CriticInputSchema.safeParse({ frames: [{ route: "/" }], diff: { before: {}, after: {} } }).success).toBe(false);
    expect(
      CriticReportSchema.safeParse({
        findings: [{ critic: "copy", severity: "blocking", message: "Says “click here”" }],
        blocking: 1,
        critics: [
          { id: "copy", ok: true, findings: 1 },
          { id: "broken", ok: false, error: "threw", findings: 0 },
        ],
      }).success,
    ).toBe(true);
  });

  it("types a critic: review only, sync or async", async () => {
    const critic: Critic = { id: "none", title: "None", review: async () => [] };
    expect(await critic.review({ frames: [], diff: { before: {}, after: {} } })).toEqual([]);
    expect(CRITIC_API_VERSION).toBe(1);
  });
});
