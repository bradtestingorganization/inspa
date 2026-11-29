// The check pass and the on-system score (#444, master doc › E15 › RN-11, RN-12): the pure parts.
import { CheckResultSchema, StepCheckSchema } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { fakeCheckFix, parseFakeBlocks, parseFakeStyles } from "../agent/fake.js";
import { checkDiff } from "../guardrails/offSystem.js";
import { checkLine, checkStatus, checkStep, offTokenFinding, onSystemScore, retryNote, stepCheck, sumOnSystem, type CheckStepInput } from "./check-pass.js";

// Colours are built at run time: raw hex outside the token files fails lint.
const hex = (s: string) => `#${s}`;
const RED = hex("d92d20");
const tokens = [
  { name: "--color-danger", value: hex("d92d21") },
  { name: "--space-2", value: "8px" },
];
const file = "src/Pill.tsx";
const before = { [file]: 'export const Pill = () => <span className="pill">Overdue</span>;\n' };
const rawAfter = { [file]: `export const Pill = () => <span className="pill" style={{ color: "${RED}", padding: "var(--space-2)" }}>Overdue</span>;\n` };
const tokenAfter = {
  [file]: 'export const Pill = () => <span className="pill" style={{ color: "var(--color-danger)", padding: "var(--space-2)" }}>Overdue</span>;\n',
};

const input = (after: Record<string, string>, extra: Partial<CheckStepInput> = {}): CheckStepInput => ({
  root: "/repo",
  attempt: 1,
  files: [file],
  before,
  after,
  findings: checkDiff({ before, after, tokens }),
  tokens,
  ...extra,
});

describe("onSystemScore (RN-12)", () => {
  it("counts token references, component uses and raw values on added lines", () => {
    const after = { [file]: `${rawAfter[file]}export const Row = () => <Button>Pay</Button>;\n` };
    const score = onSystemScore({ before, after, findings: checkDiff({ before, after, tokens }), tokens, components: [{ name: "Button" }] });
    expect(score).toEqual({ tokens: 1, components: 1, raw: 1, share: 0.667 });
  });

  it("is 100% when every changed value is a token, and has no share when no values changed", () => {
    expect(onSystemScore({ before, after: tokenAfter, findings: [], tokens })).toEqual({ tokens: 2, components: 0, raw: 0, share: 1 });
    const text = { [file]: before[file]!.replace("Overdue", "Late") };
    expect(onSystemScore({ before, after: text, findings: [], tokens })).toEqual({ tokens: 0, components: 0, raw: 0 });
  });

  it("does not count an unknown variable as a token when the project has a token list", () => {
    const after = { [file]: 'const s = { color: "var(--not-ours)" };\n' };
    expect(onSystemScore({ before: {}, after, findings: [], tokens }).tokens).toBe(0);
    expect(onSystemScore({ before: {}, after, findings: [] }).tokens).toBe(1);
  });

  it("leaves token declarations and comments out", () => {
    const after = { "src/tokens.css": `:root {\n  --color-new: ${RED};\n  /* var(--color-danger) */\n}\n` };
    expect(onSystemScore({ before: {}, after, findings: [], tokens })).toEqual({ tokens: 0, components: 0, raw: 0 });
  });

  it("sums counts across steps, never shares", () => {
    const a = { tokens: 1, components: 0, raw: 1, share: 0.5 };
    const b = { tokens: 8, components: 1, raw: 0, share: 1 };
    expect(sumOnSystem([a, b, undefined])).toEqual({ tokens: 9, components: 1, raw: 1, share: 0.909 });
    expect(sumOnSystem([])).toEqual({ tokens: 0, components: 0, raw: 0 });
  });
});

describe("checkStep (RN-11)", () => {
  it("fails on a raw hex, says which token to use, and scores the step", async () => {
    const r = await checkStep(input(rawAfter));
    expect(CheckResultSchema.parse(r)).toEqual(r);
    expect(r.passed).toBe(false);
    expect(r.rendered).toBe(false);
    expect(r.findings).toEqual([
      { kind: "off-token", message: `${RED} is not a token; use var(--color-danger)`, file, line: 1, value: RED, suggestion: "--color-danger", blocking: true },
    ]);
    expect(r.score).toEqual({ tokens: 1, components: 0, raw: 1, share: 0.5 });
    expect(checkLine(r)).toBe("1 value off-token · on-system 50%");
  });

  it("passes an on-system step", async () => {
    const r = await checkStep(input(tokenAfter));
    expect(r).toMatchObject({ passed: true, findings: [], score: { share: 1 } });
    expect(checkLine(r)).toBe("Checked · on-system 100%");
  });

  it("fails on text below 4.5:1 that the diff sets", async () => {
    const after = { "src/pill.css": `.pill {\n  color: ${hex("999999")};\n  background-color: ${hex("ffffff")};\n}\n` };
    const r = await checkStep({ root: "/repo", attempt: 1, files: ["src/pill.css"], before: {}, after, findings: [] });
    expect(r.passed).toBe(false);
    expect(r.findings).toEqual([expect.objectContaining({ kind: "contrast", file: "src/pill.css", line: 2, blocking: true })]);
    expect(r.findings[0]!.message).toMatch(/is 2\.85:1, needs 4\.5:1/);
  });

  it("takes the renderer's shots and findings, and a critic's blocking findings fail it (P1-3 hook)", async () => {
    const r = await checkStep(
      input(tokenAfter, {
        options: {
          render: {
            render: async () => ({
              shots: [{ frame: "Invoices", state: "Empty", size: "sm", path: ".inspa/checks/r1/invoices-empty-sm.png" }],
              findings: [{ kind: "overflow", message: "The pill is clipped", frame: "Invoices · Empty · sm", blocking: true }],
            }),
          },
          critics: [
            { name: "copy", review: async () => [{ kind: "critic", message: "Say Overdue, not Late", blocking: true }] },
            { name: "quiet", review: async () => [{ kind: "critic", message: "Consider a shorter label", blocking: false }] },
          ],
        },
      }),
    );
    expect(r.rendered).toBe(true);
    expect(r.shots).toHaveLength(1);
    expect(r.passed).toBe(false);
    expect(r.findings.map((f) => [f.kind, f.by, f.blocking])).toEqual([
      ["overflow", undefined, true],
      ["critic", "copy", true],
      ["critic", "quiet", false],
    ]);
    expect(retryNote(r)).toContain("Screenshots of the frames you changed are attached: .inspa/checks/r1/invoices-empty-sm.png.");
  });

  it("never fails a step because a hook threw: it says so as advice", async () => {
    const r = await checkStep(
      input(tokenAfter, {
        options: {
          render: { render: async () => Promise.reject(new Error("no browser")) },
          critics: [{ name: "copy", review: async () => Promise.reject(new Error("boom")) }],
        },
      }),
    );
    expect(r.passed).toBe(true);
    expect(r.rendered).toBe(false);
    expect(r.findings.map((f) => f.message)).toEqual(["The frames could not be rendered: no browser", "copy could not review this step: boom"]);
  });

  it("keeps blocking findings first when it has to cap them", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ kind: "critic" as const, message: `note ${i}`, blocking: false }));
    const r = await checkStep(input(rawAfter, { options: { critics: [{ name: "noisy", review: async () => many }] } }));
    expect(r.findings).toHaveLength(50);
    expect(r.more).toBe(11);
    expect(r.findings[0]).toMatchObject({ kind: "off-token", blocking: true });
    expect(r.passed).toBe(false);
  });

  it("treats a raw element where a component exists as advice, counted raw", () => {
    expect(offTokenFinding({ file, line: 3, kind: "rebuilt-component", value: "button", suggestion: "Button" })).toMatchObject({
      blocking: false,
      suggestion: "Button",
    });
    expect(offTokenFinding({ file, line: 3, kind: "client-boundary", value: "useState" })).toBeUndefined();
  });
});

describe("the retry", () => {
  it("writes the findings as prose an agent cannot take for style lines", async () => {
    const r = await checkStep(input(rawAfter));
    const note = retryNote(r);
    expect(note).toContain(`1. ${file} line 1: ${RED} is not a token; use var(--color-danger)`);
    expect(parseFakeStyles(note)).toEqual([]);
    expect(parseFakeBlocks(note).size).toBe(0);
  });

  it("the FakeAgent's retry uses the suggested token, and leaves a value with no suggestion", () => {
    expect(
      fakeCheckFix(
        [
          ["color", RED],
          ["padding", "var(--space-2)"],
        ],
        [{ value: RED, suggestion: "--color-danger" }],
      ),
    ).toEqual([
      ["color", "var(--color-danger)"],
      ["padding", "var(--space-2)"],
    ]);
    expect(fakeCheckFix([["color", RED]], [{ value: RED }])).toEqual([["color", RED]]);
  });

  it("a step lands with the last look, the first one kept, and marked only when it still fails", async () => {
    const first = await checkStep(input(rawAfter));
    const fixed = await checkStep(input(tokenAfter, { attempt: 2 }));
    const still = await checkStep(input(rawAfter, { attempt: 2 }));
    const ok = stepCheck(first, fixed);
    const marked = stepCheck(first, still);
    for (const c of [ok, marked, stepCheck(fixed)]) expect(StepCheckSchema.parse(c)).toEqual(c);
    expect(ok).toMatchObject({ retried: true, marked: false, result: { attempt: 2, passed: true } });
    expect(marked).toMatchObject({ retried: true, marked: true });
    expect([checkStatus(ok), checkStatus(marked)]).toEqual(["Checked", "Needs a look"]);
    expect(StepCheckSchema.safeParse({ result: fixed, retried: false, marked: false }).success).toBe(true);
    expect(StepCheckSchema.safeParse({ result: still, first: fixed, retried: true, marked: true }).success).toBe(false);
  });
});
