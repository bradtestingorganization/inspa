import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeOpenPlan, planOpenRun, OpenPlanMissing, type OpenRunContext } from "@inspa/agents";
import { ClaudeAgent, type SdkMessage } from "@inspa/agents";
import { FakeAgent, FAKE_WIDER_HINT } from "./fake.js";
import { FAKE_OPEN_LINE, fakeOpenPlan } from "@inspa/agents";
import type { EditTask } from "./types.js";

/** Ledgerly's screens, with the page files route resolution gives them. */
const LEDGERLY: OpenRunContext = {
  screens: [
    { route: "/invoices", file: "src/billing/InvoicesPage.tsx", name: "Invoices" },
    { route: "/customers", file: "src/pages/Customers.tsx", name: "Customers" },
    { route: "/reports", file: "src/pages/Reports.tsx", name: "Reports" },
  ],
  visible: ["/invoices", "/customers", "/reports"],
  focus: "/customers",
  shell: ["src/App.tsx", "src/layout/Sidebar.tsx"],
};
/** A plain single-page app: no router, an entry and what it imports. */
const NO_ROUTER: OpenRunContext = { screens: [], entry: ["src/main.tsx", "src/App.tsx", "src/Counter.tsx", "src/App.css"] };

const task = (prompt: string, openRun: OpenRunContext): EditTask => ({ prompt, context: { target: { file: "src/main.tsx", line: 1 } }, openRun });

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-fake-open-"));
  for (const f of [
    "src/billing/InvoicesPage.tsx",
    "src/pages/Customers.tsx",
    "src/pages/Reports.tsx",
    "src/App.tsx",
    "src/layout/Sidebar.tsx",
    "src/main.tsx",
    "src/Counter.tsx",
  ]) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), `export const X = () => null;\n`);
  }
  writeFileSync(join(root, "src/billing/InvoicesPage.tsx"), 'import "./InvoicesPage.css";\nexport const InvoicesPage = () => <h1>Invoices</h1>;\n');
  writeFileSync(join(root, "src/billing/InvoicesPage.css"), "h1 { color: black; }\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("fakeOpenPlan", () => {
  it("plans the screen the prompt names, over the one in focus", () => {
    expect(fakeOpenPlan(task("make the invoices table header bold", LEDGERLY))).toEqual({
      items: [{ file: "src/billing/InvoicesPage.tsx", screen: "/invoices", why: "the Invoices screen" }],
    });
    expect(fakeOpenPlan(task("tidy the customer list", LEDGERLY))?.items[0]?.file, "singular of the route").toBe("src/pages/Customers.tsx");
  });

  it("plans the shared shell for a change to every screen", () => {
    expect(fakeOpenPlan(task("add a footer to every screen", LEDGERLY))).toEqual({
      items: [{ file: "src/App.tsx", screen: "*", why: "shared by every screen" }],
    });
  });

  it("falls back to the screen in focus when the prompt names none", () => {
    expect(fakeOpenPlan(task("make it calmer", LEDGERLY))?.items[0]).toMatchObject({ file: "src/pages/Customers.tsx", screen: "/customers" });
  });

  it("plans the entry's components in an app with no router", () => {
    expect(fakeOpenPlan(task("make the counter bigger", NO_ROUTER))).toEqual({ items: [{ file: "src/Counter.tsx", why: "the app's own component" }] });
    expect(fakeOpenPlan(task("softer colours", NO_ROUTER))?.items[0]?.file).toBe("src/App.tsx");
    expect(fakeOpenPlan(task("a footer on every page", NO_ROUTER))?.items[0]).toEqual({ file: "src/App.tsx", why: "shared by every screen" });
    expect(fakeOpenPlan(task("x", { screens: [] }))).toBeUndefined();
  });
});

describe("FakeAgent open run", () => {
  async function openRun(prompt: string, ctx: OpenRunContext) {
    const agent = new FakeAgent();
    const events: string[] = [];
    const opts = { cwd: root, onEvent: (e: { message: string }) => events.push(e.message) };
    const plans: string[][] = [];
    const planned = await planOpenRun(
      task(prompt, ctx),
      (p) => agent.planOpen(task(prompt, ctx), p, opts),
      (plan) => plans.push(describeOpenPlan(plan)),
    );
    const result = await agent.run(planned, opts);
    return { result, plans, events };
  }

  it("states its plan first, then edits only the planned page file", async () => {
    const { result, plans } = await openRun("make the invoices table header bold", LEDGERLY);
    expect(plans).toEqual([["src/billing/InvoicesPage.tsx (/invoices): the Invoices screen"]]);
    expect(result.changedFiles).toEqual(["src/billing/InvoicesPage.tsx"]);
    expect(result.mode).toBe("scoped");
    expect(readFileSync(join(root, "src/billing/InvoicesPage.tsx"), "utf8")).toContain(`${FAKE_OPEN_LINE}make the invoices table header bold`);
    expect(readFileSync(join(root, "src/App.tsx"), "utf8")).not.toContain(FAKE_OPEN_LINE);
  });

  it("edits the shared shell for every screen, and the plan says so", async () => {
    const { result, plans } = await openRun("add a footer to every screen", LEDGERLY);
    expect(plans).toEqual([["src/App.tsx (every screen): shared by every screen"]]);
    expect(result.changedFiles).toEqual(["src/App.tsx"]);
    expect(result.summary).toContain("for every screen");
  });

  it("runs in an app with no router and edits the entry's component", async () => {
    const { result } = await openRun("make the counter bigger", NO_ROUTER);
    expect(result.changedFiles).toEqual(["src/Counter.tsx"]);
  });

  it("writes outside its plan only after asking for a wider search", async () => {
    const { result } = await openRun(`make the invoices header bold ${FAKE_WIDER_HINT}`, LEDGERLY);
    expect(result.widened).toBe(true);
    expect(result.mode).toBe("open");
  });

  it("is held by its hold file like any other run (OP-5): planned at once, edits only once the file appears", async () => {
    const hold = join(root, "..", `${root.split(/[\\/]/).pop()}.hold`);
    const agent = new FakeAgent({ holdFile: hold, holdTimeoutMs: 5000 });
    const t = task("make the invoices table header bold", LEDGERLY);
    const planned = await planOpenRun(t, (p) => agent.planOpen(t, p, { cwd: root }));
    expect(planned.openRun?.plan?.items[0]?.file).toBe("src/billing/InvoicesPage.tsx");
    let landed = false;
    const run = agent.run(planned, { cwd: root }).then((r) => ((landed = true), r));
    await new Promise((r) => setTimeout(r, 300));
    expect(landed).toBe(false);
    expect(readFileSync(join(root, "src/billing/InvoicesPage.tsx"), "utf8")).not.toContain(FAKE_OPEN_LINE);
    writeFileSync(hold, "");
    try {
      expect((await run).changedFiles).toEqual(["src/billing/InvoicesPage.tsx"]);
    } finally {
      rmSync(hold, { force: true });
    }
  });

  it("a held open run ends at once on Stop", async () => {
    const agent = new FakeAgent({ holdFile: join(root, "never.hold"), holdTimeoutMs: 5000 });
    const t = task("make the invoices table header bold", LEDGERLY);
    const planned = await planOpenRun(t, (p) => agent.planOpen(t, p, { cwd: root }));
    const stop = new AbortController();
    const run = agent.run(planned, { cwd: root, signal: stop.signal });
    setTimeout(() => stop.abort(), 50);
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(readFileSync(join(root, "src/billing/InvoicesPage.tsx"), "utf8")).not.toContain(FAKE_OPEN_LINE);
  });

  it("changes nothing when it finds no file to plan", async () => {
    const agent = new FakeAgent();
    const t = task("x", { screens: [] });
    await expect(planOpenRun(t, (p) => agent.planOpen(t, p, { cwd: root }))).rejects.toBeInstanceOf(OpenPlanMissing);
  });
});

describe("ClaudeAgent.planOpen", () => {
  it("asks the plan prompt with read-only tools, and its PLAN lines become the run's plan", async () => {
    let seen: { prompt: string; options: Record<string, unknown> } | undefined;
    const agent = new ClaudeAgent({
      query: (params) => {
        seen = params as { prompt: string; options: Record<string, unknown> };
        return (async function* (): AsyncGenerator<SdkMessage> {
          yield { type: "result", subtype: "success", result: "PLAN: src/billing/InvoicesPage.tsx | /invoices | bold header" };
        })();
      },
    });
    const t = task("make the invoices table header bold", LEDGERLY);
    const planned = await planOpenRun(t, (p) => agent.planOpen(t, p, { cwd: root }));
    expect(seen!.prompt).toContain("- /invoices (Invoices): src/billing/InvoicesPage.tsx [on the canvas]");
    const canUse = seen!.options["canUseTool"] as (tool: string, i: Record<string, unknown>) => Promise<{ behavior: string }>;
    expect((await canUse("Edit", { file_path: "src/App.tsx" })).behavior).toBe("deny");
    expect(planned.openRun?.plan?.items).toEqual([{ file: "src/billing/InvoicesPage.tsx", screen: "/invoices", why: "bold header" }]);
  });
});
