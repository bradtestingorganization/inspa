import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildClaudePrompt, ClaudeAgent, type SdkMessage } from "./agent/claude.js";
import { FAKE_PLAN_QUESTION, FakeAgent, fakeEditPlanFor } from "./agent/fake.js";
import type { AgentAdapter, EditContext } from "./agent/types.js";
import {
  buildEditPlanPrompt,
  describeApprovedPlan,
  EditPlanError,
  normalizeApprovedPlan,
  parseEditPlan,
  planEdit,
  planSuggestion,
  MAX_PLAN_QUESTIONS,
} from "./edit-plan.js";
import { PlanParseError } from "./plan.js";

const context: EditContext = {
  target: { file: "src/billing/InvoiceTable.tsx", line: 14, component: "InvoiceTable" },
  tokens: [{ name: "--color-accent", value: "#4f46e5" }],
};

const PLAN = {
  steps: ["1. Raise header weight to 600", "Use --color-accent for links"],
  files: ["src/billing/InvoiceTable.tsx", "src/billing/InvoiceTable.css"],
  components: ["InvoiceTable"],
  tokens: ["--color-accent"],
  questions: ["Keep the zebra rows?", "Serif headings?", "Darker footer?", "One too many?"],
};

describe("parseEditPlan", () => {
  it("reads a JSON plan inside prose or a fence, strips numbering, caps questions at 3", () => {
    for (const raw of [JSON.stringify(PLAN), `Here's the plan:\n${JSON.stringify(PLAN)}\nOK?`, "```json\n" + JSON.stringify(PLAN) + "\n```"]) {
      const p = parseEditPlan(raw);
      expect(p.steps).toEqual(["Raise header weight to 600", "Use --color-accent for links"]);
      expect(p.files).toEqual(PLAN.files);
      expect(p.components).toEqual(["InvoiceTable"]);
      expect(p.tokens).toEqual(["--color-accent"]);
      expect(p.questions).toHaveLength(MAX_PLAN_QUESTIONS);
    }
  });

  it("defaults the lists and refuses a plan without steps", () => {
    expect(parseEditPlan('{"steps":["Do it"]}')).toEqual({ steps: ["Do it"], files: [], components: [], tokens: [], questions: [] });
    expect(() => parseEditPlan('{"steps":[]}')).toThrow(PlanParseError);
    expect(() => parseEditPlan("no json here")).toThrow(PlanParseError);
    expect(() => parseEditPlan('["a list"]')).toThrow(PlanParseError);
  });
});

describe("normalizeApprovedPlan", () => {
  it("keeps edited steps and answered questions only", () => {
    expect(
      normalizeApprovedPlan({
        steps: [" 1. Bolder header ", "", "Accent links"],
        answers: [
          { question: "Zebra rows?", answer: "yes" },
          { question: "Serif?", answer: "  " },
        ],
      }),
    ).toEqual({ steps: ["Bolder header", "Accent links"], answers: [{ question: "Zebra rows?", answer: "yes" }] });
  });

  it("refuses bad shapes and an empty plan", () => {
    expect(() => normalizeApprovedPlan(null)).toThrow(PlanParseError);
    expect(() => normalizeApprovedPlan({ steps: "x" })).toThrow(/list/);
    expect(() => normalizeApprovedPlan({ steps: ["  "] })).toThrow(/at least one step/);
    expect(() => normalizeApprovedPlan({ steps: ["a"], answers: "x" })).toThrow(/answers/);
  });
});

describe("prompts", () => {
  it("the planner prompt is read-only, has the request and element, and asks for JSON", () => {
    const p = buildEditPlanPrompt({ prompt: "make this page feel more premium", context });
    expect(p).toContain("Do NOT edit any files");
    expect(p).toContain("Designer's request: make this page feel more premium");
    expect(p).toContain("src/billing/InvoiceTable.tsx:14");
    expect(p).toContain("--color-accent");
    expect(p).toContain('"questions"');
  });

  it("an edit run gets the approved plan and the answers", () => {
    const lines = describeApprovedPlan({ steps: ["Bolder header", "Accent links"], answers: [{ question: "Zebra?", answer: "no" }] });
    expect(lines.join("\n")).toContain("1. Bolder header\n2. Accent links");
    expect(lines.join("\n")).toContain("Q: Zebra?\n  A: no");
    expect(describeApprovedPlan(undefined)).toEqual([]);
    const prompt = buildClaudePrompt({ prompt: "premium", context, plan: { steps: ["Bolder header"] } });
    expect(prompt).toContain("approved this plan");
    expect(prompt).toContain("1. Bolder header");
    expect(buildClaudePrompt({ prompt: "premium", context })).not.toContain("approved this plan");
  });
});

describe("planSuggestion", () => {
  it("suggests Plan for broad prompts, no selection, or a selection across screens", () => {
    expect(planSuggestion("make this page feel more premium", { selected: true })).toMatch(/broad/);
    expect(planSuggestion("tighten spacing on all screens", { selected: true })).toMatch(/broad/);
    expect(planSuggestion("redesign the header", { selected: true })).toMatch(/broad/);
    expect(planSuggestion("bolder", { selected: false })).toMatch(/Nothing is selected/);
    expect(planSuggestion("bolder", { selected: true, files: ["a.tsx", "b.tsx"] })).toMatch(/more than one screen/);
  });

  it("stays quiet for a focused prompt or an empty one", () => {
    expect(planSuggestion("make the header bold", { selected: true, files: ["a.tsx", "a.tsx"] })).toBeNull();
    expect(planSuggestion("   ", { selected: false })).toBeNull();
  });
});

describe("planEdit", () => {
  it("the FakeAgent plans deterministically and edits nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-plan-"));
    try {
      mkdirSync(join(dir, "src/billing"), { recursive: true });
      const src = "export const T = () => <th>Customer</th>;\n";
      writeFileSync(join(dir, "src/billing/InvoiceTable.tsx"), src);
      const plan = await planEdit({ agent: new FakeAgent(), prompt: "premium", context, cwd: dir });
      expect(plan).toEqual(fakeEditPlanFor({ prompt: "premium", context }));
      expect(plan.steps).toHaveLength(2);
      expect(plan.files).toEqual(["src/billing/InvoiceTable.tsx"]);
      expect(plan.components).toEqual(["InvoiceTable"]);
      expect(plan.questions).toEqual([FAKE_PLAN_QUESTION]);
      expect(readFileSync(join(dir, "src/billing/InvoiceTable.tsx"), "utf8")).toBe(src);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says why when the agent can't plan, fails, or answers nonsense", async () => {
    const noPlan: AgentAdapter = { name: "bare", run: async () => ({ changedFiles: [], summary: "" }) };
    await expect(planEdit({ agent: noPlan, prompt: "x", context, cwd: "." })).rejects.toThrow(/bare agent can't plan/);
    const failing: AgentAdapter = { ...noPlan, planEdit: async () => Promise.reject(new Error("offline")) };
    await expect(planEdit({ agent: failing, prompt: "x", context, cwd: "." })).rejects.toThrow(/Planning failed: offline/);
    const junk: AgentAdapter = { ...noPlan, planEdit: async () => "I'd rather not" };
    await expect(planEdit({ agent: junk, prompt: "x", context, cwd: "." })).rejects.toBeInstanceOf(EditPlanError);
  });

  it("ClaudeAgent.planEdit runs read-only with the plan prompt", async () => {
    let seen: { prompt: unknown; options: Record<string, unknown> } | undefined;
    const agent = new ClaudeAgent({
      query: (params) => {
        seen = params;
        return (async function* (): AsyncGenerator<SdkMessage> {
          yield { type: "result", subtype: "success", result: JSON.stringify(PLAN) };
        })();
      },
    });
    const plan = await planEdit({ agent, prompt: "premium", context, cwd: "/tmp/app" });
    expect(plan.steps[0]).toBe("Raise header weight to 600");
    expect(String(seen!.prompt)).toContain("Do NOT edit any files");
    const canUse = seen!.options["canUseTool"] as (t: string, i: Record<string, unknown>) => Promise<{ behavior: string }>;
    expect((await canUse("Edit", { file_path: "/tmp/app/a.tsx" })).behavior).toBe("deny");
    expect((await canUse("Read", { file_path: "/tmp/app/a.tsx" })).behavior).toBe("allow");
  });
});

describe("FakeAgent with an approved plan", () => {
  it("says it followed the plan and how many answers it got", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-plan-run-"));
    try {
      mkdirSync(join(dir, "src/billing"), { recursive: true });
      writeFileSync(join(dir, "src/billing/InvoiceTable.tsx"), "export const T = () => (\n  <table>\n    <th>Customer</th>\n  </table>\n);\n");
      const r = await new FakeAgent().run(
        {
          prompt: "premium",
          context: { target: { file: "src/billing/InvoiceTable.tsx", line: 3, column: 5, component: "InvoiceTable" } },
          plan: { steps: ["a", "b"], answers: [{ question: "q", answer: "yes" }] },
        },
        { cwd: dir },
      );
      expect(r.summary).toContain("(following a 2-step plan with 1 answer)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
