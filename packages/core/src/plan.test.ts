import { describe, expect, it } from "vitest";
import { buildClaudePrompt, ClaudeAgent, type SdkMessage } from "@inspa/agents";
import { FakeAgent, fakePlanFor } from "./agent/fake.js";
import type { AgentAdapter, EditContext, EditTask } from "./agent/types.js";
import { buildPlanPrompt, fallbackPlan, normalizeDirections, outsideScope, parsePlan, PlanParseError, planVariants, scopeFiles } from "./plan.js";

const context: EditContext = {
  target: { file: "src/billing/InvoiceTable.tsx", line: 42, component: "InvoiceTable" },
  tokens: [
    { name: "--space-2", value: "8px" },
    { name: "--color-surface-2", value: "#f4f5f7" },
  ],
  styles: { padding: "12px 16px", "font-size": "14px" },
};

const PLAN = {
  directions: [
    { name: "Compact", changes: ["row height 48→36 (--space-2 padding)", "header 14px semibold"] },
    { name: "Zebra", changes: ["zebra rows with --color-surface-2"] },
    { name: "Airy", changes: ["row padding --space-4"] },
  ],
};

describe("parsePlan", () => {
  it("reads a JSON plan, also inside prose or a ``` fence", () => {
    expect(parsePlan(JSON.stringify(PLAN), 3)).toEqual(PLAN.directions);
    expect(parsePlan(`Sure! Here you go:\n${JSON.stringify(PLAN)}\nHope that helps.`, 3)).toEqual(PLAN.directions);
    expect(parsePlan("```json\n" + JSON.stringify(PLAN, null, 2) + "\n```", 3)).toEqual(PLAN.directions);
    expect(parsePlan(JSON.stringify(PLAN.directions), 2)).toEqual(PLAN.directions.slice(0, 2));
  });

  it("tidies names and change lines and makes names unique", () => {
    const out = parsePlan(
      JSON.stringify([
        { name: "  Bold  ", changes: ["  weight 600 ", ""] },
        { name: "bold", changes: "one string change" },
      ]),
      2,
    );
    expect(out).toEqual([
      { name: "Bold", changes: ["weight 600"] },
      { name: "bold 2", changes: ["one string change"] },
    ]);
  });

  it("throws on malformed output", () => {
    expect(() => parsePlan("I can't do that", 3)).toThrow(PlanParseError);
    expect(() => parsePlan('{"directions": "nope"}', 3)).toThrow(/must be a list/);
    expect(() => parsePlan('{"directions": [{"changes": ["x"]}]}', 1)).toThrow(/no name/);
    expect(() => parsePlan(JSON.stringify(PLAN), 4)).toThrow(/planned 3 direction\(s\), 4 were asked for/);
    expect(() => parsePlan('[{"name": "Empty", "changes": []}]', 1)).toThrow(/no concrete changes/);
    expect(() => parsePlan('{"directions": [ {"name": "A", ', 1)).toThrow(PlanParseError);
  });
});

describe("normalizeDirections", () => {
  it("accepts designer-edited directions, including ones without changes", () => {
    expect(normalizeDirections([{ name: "A", changes: [] }])).toEqual([{ name: "A", changes: [] }]);
    expect(() => normalizeDirections("x")).toThrow(PlanParseError);
    expect(() => normalizeDirections(Array.from({ length: 27 }, (_, i) => ({ name: `D${i}`, changes: [] })))).toThrow(/at most 26/);
  });
});

describe("planVariants", () => {
  const base = { prompt: "make it denser", context, n: 3, cwd: "/tmp/app" };

  it("returns the agent's plan", async () => {
    const agent: AgentAdapter = {
      name: "stub",
      run: async () => ({ changedFiles: [], summary: "" }),
      plan: async () => JSON.stringify(PLAN),
    };
    expect(await planVariants({ ...base, agent })).toEqual({ directions: PLAN.directions, planned: true });
  });

  it("falls back to the old behaviour with a visible note on malformed output", async () => {
    const agent: AgentAdapter = {
      name: "stub",
      run: async () => ({ changedFiles: [], summary: "" }),
      plan: async () => "Here are three ideas: compact, zebra and airy.",
    };
    const plan = await planVariants({ ...base, agent });
    expect(plan.planned).toBe(false);
    expect(plan.directions).toEqual([
      { name: "Option A", changes: [] },
      { name: "Option B", changes: [] },
      { name: "Option C", changes: [] },
    ]);
    expect(plan.note).toMatch(/Couldn't plan distinct directions \(the agent's answer has no JSON plan\)/);
    expect(plan.note).toMatch(/a distinct take instead/);
  });

  it("falls back when the agent can't plan or the call fails", async () => {
    const noPlan: AgentAdapter = { name: "old", run: async () => ({ changedFiles: [], summary: "" }) };
    expect((await planVariants({ ...base, agent: noPlan })).note).toMatch(/the old agent can't plan/);
    const failing: AgentAdapter = { ...noPlan, plan: async () => Promise.reject(new Error("boom")) };
    expect((await planVariants({ ...base, agent: failing })).note).toMatch(/planning failed: boom/);
  });

  it("the FakeAgent's plan is deterministic and matches its edits", async () => {
    const plan = await planVariants({ ...base, n: 3, agent: new FakeAgent() });
    expect(plan.planned).toBe(true);
    expect(plan.directions).toEqual(fakePlanFor(3));
    expect(plan.directions.map((d) => d.name)).toEqual(["Warm", "Cool", "Fresh"]);
    expect(plan.directions[1]!.changes).toEqual(["background var(--inspa-fake-b, #bfdbfe)", 'mark the element data-inspa-edit="b"']);
    expect(
      fakePlanFor(7)
        .map((d) => d.name)
        .slice(5),
    ).toEqual(["Warm 2", "Cool 2"]);
  });

  it("ClaudeAgent.plan sends the planning prompt with read-only tools and returns the answer", async () => {
    let seen: { prompt: string; options: Record<string, unknown> } | undefined;
    const agent = new ClaudeAgent({
      query: (params) => {
        seen = params as { prompt: string; options: Record<string, unknown> };
        return (async function* (): AsyncGenerator<SdkMessage> {
          yield { type: "result", subtype: "success", result: JSON.stringify(PLAN) };
        })();
      },
    });
    const plan = await planVariants({ ...base, agent });
    expect(plan.planned).toBe(true);
    expect(seen!.prompt).toContain("Plan exactly 3 clearly different, specific directions");
    expect(seen!.prompt).toContain("- --space-2: 8px");
    expect(seen!.prompt).toContain("- padding: 12px 16px");
    const canUse = seen!.options["canUseTool"] as (t: string, i: Record<string, unknown>) => Promise<{ behavior: string }>;
    expect((await canUse("Edit", { file_path: "src/x.tsx" })).behavior).toBe("deny");
    expect((await canUse("Read", { file_path: "src/x.tsx" })).behavior).toBe("allow");
  });
});

describe("prompts", () => {
  it("the plan prompt has the request, element, current styles and tokens, and asks for JSON", () => {
    const p = buildPlanPrompt({ prompt: "make it denser", context, n: 3 });
    expect(p).toContain("Designer's request: make it denser");
    expect(p).toContain("Selected element: <InvoiceTable> src/billing/InvoiceTable.tsx:42");
    expect(p).toContain("- font-size: 14px");
    expect(p).toContain("- --color-surface-2: #f4f5f7");
    expect(p).toContain('{"directions":[{"name":"Compact","changes":["…","…"]}]}');
  });

  it("each variant's prompt contains its own direction and the scope instruction", () => {
    const task: EditTask = { prompt: "make it denser", context, variantCount: 3 };
    const prompts = PLAN.directions.map((direction, variant) => buildClaudePrompt({ ...task, variant, direction }));
    expect(prompts[0]).toContain('This is option A of 3: "Compact". Make exactly these changes, and nothing else:');
    expect(prompts[0]).toContain("- row height 48→36 (--space-2 padding)");
    expect(prompts[0]).not.toContain("zebra rows");
    expect(prompts[1]).toContain('option B of 3: "Zebra"');
    expect(prompts[1]).toContain("- zebra rows with --color-surface-2");
    for (const p of prompts) {
      expect(p).toContain("Edit only the selected element/component (src/billing/InvoiceTable.tsx) and its own CSS");
    }
  });

  it("the edit prompt lists what the designer @-mentioned (#424)", () => {
    const p = buildClaudePrompt({
      prompt: "make it @color-surface-2 like @Card",
      context: {
        ...context,
        mentions: { tokens: [{ name: "--color-surface-2", value: "#f4f5f7" }], components: [{ name: "Card", file: "src/components/Card.tsx", line: 3 }] },
      },
    });
    expect(p).toContain("The designer named these with @ in the request; use exactly these:");
    expect(p).toContain("- token --color-surface-2: #f4f5f7");
    expect(p).toContain("- component <Card> src/components/Card.tsx:3");
    expect(buildClaudePrompt({ prompt: "x", context })).not.toContain("named these with @");
  });

  it("without a direction (the fallback), a variant is still asked for a distinct take", () => {
    const p = buildClaudePrompt({ prompt: "x", context, variant: 1, variantCount: 3, direction: { name: "Option B", changes: [] } });
    expect(p).toContain("This is option 2 of 3. Make it a distinct take on the request");
    expect(p).toContain("build this one only, even if the request asks for several");
  });
});

describe("outsideScope", () => {
  it("flags files outside the selected component, its CSS and named files", () => {
    const changed = [
      "src/billing/InvoiceTable.tsx",
      "src/billing/InvoiceTable.css",
      "src/billing/InvoiceTable.module.css",
      "src/tokens.css",
      "src/layout/Sidebar.tsx",
      "src/components/Button.css",
    ];
    expect(outsideScope(changed, context)).toEqual(["src/components/Button.css", "src/layout/Sidebar.tsx", "src/tokens.css"]);
    const direction = { name: "Tokens", changes: ["add --color-surface-3 to tokens.css"] };
    expect(outsideScope(changed, context, direction)).toEqual(["src/components/Button.css", "src/layout/Sidebar.tsx"]);
  });

  it("counts the shared component's definition and call site as in scope", () => {
    const ctx: EditContext = {
      target: { file: "src/billing/InvoicesPage.tsx", line: 10 },
      scope: { kind: "instance", component: "Button", instance: "src/billing/InvoicesPage.tsx:10:5", definition: "src/components/Button.tsx:3:1" },
    };
    expect(outsideScope(["src/components/Button.tsx", "src/components/Button.css", "src/App.tsx"], ctx)).toEqual(["src/App.tsx"]);
  });

  it("flow-level options (#258): every screen of the selection, and its component's files, is in scope", () => {
    const ctx: EditContext = {
      target: { file: "src/flow/Invoices.tsx", line: 4 },
      also: [
        { target: { file: "src/flow/Detail.tsx", line: 4 } },
        { target: { file: "src/flow/Pay.tsx", line: 4 } },
        {
          target: { file: "src/components/Receipt.tsx", line: 2 },
          scope: { kind: "instance", component: "Receipt", instance: "src/flow/Done.tsx:6:5", definition: "src/components/Receipt.tsx:2:1" },
        },
      ],
    };
    expect([...scopeFiles(ctx)].sort()).toEqual([
      "src/components/Receipt.tsx",
      "src/flow/Detail.tsx",
      "src/flow/Done.tsx",
      "src/flow/Invoices.tsx",
      "src/flow/Pay.tsx",
    ]);
    const changed = ["src/flow/Invoices.tsx", "src/flow/Detail.tsx", "src/flow/Pay.tsx", "src/flow/Done.tsx", "src/layout/Sidebar.tsx"];
    expect(outsideScope(changed, ctx)).toEqual(["src/layout/Sidebar.tsx"]);
  });

  it("fallbackPlan makes N generic options", () => {
    expect(fallbackPlan(2, "why").directions.map((d) => d.name)).toEqual(["Option A", "Option B"]);
  });
});
