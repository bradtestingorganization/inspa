import { readFileSync } from "node:fs";
import { CriticReportSchema, type Critic, type CriticInput } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { applyFakeEdit } from "../agent/fake.js";
import { blockingFindings, builtinCritics, runCritics } from "./registry.js";

/** Ledgerly's real tokens (`--color-danger` is #b42318), as the check pass would see them. */
const LEDGERLY_TOKENS = Object.entries(
  JSON.parse(readFileSync(new URL("../../../../examples/ledgerly/src/tokens.json", import.meta.url), "utf8")) as Record<string, string>,
).map(([name, value]) => ({ name: `--${name}`, value }));

const FILE = "src/components/StatusPill.tsx";
const BEFORE = `export function StatusPill({ status }: { status: string }) {
  return (
    <span className="status-pill">
      {status}
    </span>
  );
}
`;

/**
 * The acceptance step (#455): the FakeAgent's own edit writes a raw #d92d20 on the pill (the canvas's
 * `- color: #d92d20` style line), and the step also adds an icon-only button with no label.
 */
function fakeStep(): CriticInput {
  const edited = applyFakeEdit(BEFORE, { line: 3 }, 0, [["color", "#d92d20"]]).source;
  const after = edited.replace("      {status}\n", "      {status}\n      <button onClick={() => dismiss()}>\n        <CloseIcon />\n      </button>\n");
  return {
    frames: [{ route: "/invoices", states: ["Data"], screenshots: [".inspa/shots/step-2-data-md.png"] }],
    diff: { before: { [FILE]: BEFORE }, after: { [FILE]: after } },
    project: { tokens: LEDGERLY_TOKENS, styleGuide: '- Never say "click here".' },
  };
}

describe("critic registry (#455)", () => {
  it("ships the design-system, accessibility and copy critics", () => {
    expect(builtinCritics().map((c) => c.id)).toEqual(["design-system", "accessibility", "copy"]);
  });

  it("acceptance: a fake-agent step with a raw #d92d20 and an unlabelled icon button gets a blocking design-system and a blocking a11y finding", async () => {
    const input = fakeStep();
    expect(input.diff.after[FILE]).toContain("#d92d20");
    const report = await runCritics(input);
    expect(CriticReportSchema.safeParse(report).success).toBe(true);
    const blocking = blockingFindings(report);
    expect(blocking).toEqual([
      expect.objectContaining({ critic: "design-system", rule: "raw-color", file: FILE, line: 3 }),
      expect.objectContaining({ critic: "accessibility", rule: "missing-name", file: FILE, line: 5 }),
    ]);
    expect(blocking[0]!.message).toContain("--color-danger");
    expect(report.blocking).toBe(2);
    expect(report.critics).toEqual([
      { id: "design-system", ok: true, findings: 1 },
      { id: "accessibility", ok: true, findings: 1 },
      { id: "copy", ok: true, findings: 0 },
    ]);
  });

  it("passes the team rules to the design-system critic: a kind the team turned off never blocks", async () => {
    const checkRules = { rules: { rules: { color: "off" as const }, ignore: [], allow: [] }, root: "/p", file: "/p/inspa.config.json", dir: "/p", errors: [] };
    const report = await runCritics(fakeStep(), { checkRules });
    expect(blockingFindings(report)).toEqual([expect.objectContaining({ critic: "accessibility", rule: "missing-name" })]);
    expect(report.critics[0]).toEqual({ id: "design-system", ok: true, findings: 0 });
  });

  it("a clean step has no blocking findings", async () => {
    const after = BEFORE.replace('className="status-pill"', 'className="status-pill" style={{ color: "var(--color-danger)" }}');
    const report = await runCritics({ frames: [], diff: { before: { [FILE]: BEFORE }, after: { [FILE]: after } }, project: { tokens: LEDGERLY_TOKENS } });
    expect(report).toEqual({ findings: [], blocking: 0, critics: expect.any(Array) });
  });

  it("stamps each finding with its critic's id, drops malformed ones, and never lets a broken critic block", async () => {
    const liar: Critic = { id: "liar", title: "Liar", review: () => [{ critic: "design-system", severity: "blocking", message: "Off" }] };
    const sloppy: Critic = {
      id: "sloppy",
      title: "Sloppy",
      review: () => [
        { critic: "sloppy", severity: "advice", message: "Fine" },
        { critic: "sloppy", severity: "fatal" as "blocking", message: "Bad" },
      ],
    };
    const thrower: Critic = {
      id: "thrower",
      title: "Thrower",
      review: async () => {
        throw new Error("boom");
      },
    };
    const report = await runCritics({ frames: [], diff: { before: {}, after: {} } }, { critics: [liar, sloppy, thrower] });
    expect(report.findings).toEqual([
      { critic: "liar", severity: "blocking", message: "Off" },
      { critic: "sloppy", severity: "advice", message: "Fine" },
    ]);
    expect(report.blocking).toBe(1);
    expect(report.critics).toEqual([
      { id: "liar", ok: true, findings: 1 },
      { id: "sloppy", ok: false, error: "1 malformed finding dropped", findings: 1 },
      { id: "thrower", ok: false, error: "boom", findings: 0 },
    ]);
  });
});
