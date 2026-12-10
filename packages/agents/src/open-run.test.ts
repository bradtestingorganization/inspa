import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EditTask } from "./adapter.js";
import { editModeFor, runWithModes, scopedFiles, WIDER_MARKER } from "./mode.js";
import {
  buildOpenPlanPrompt,
  describeOpenPlan,
  formatOpenPlan,
  OpenPlanMissing,
  openPlanScope,
  parseOpenPlan,
  planOpenRun,
  planScreens,
  type OpenRunContext,
} from "./open-run.js";
import { buildEditPrompt } from "./prompt.js";

const SCREENS: OpenRunContext = {
  screens: [
    { route: "/invoices", file: "src/billing/InvoicesPage.tsx", name: "Invoices" },
    { route: "/customers", file: "src/pages/Customers.tsx", name: "Customers" },
  ],
  visible: ["/invoices", "/customers"],
  focus: "/invoices",
  shell: ["src/App.tsx"],
};

function openTask(openRun: OpenRunContext, extra: Partial<EditTask> = {}): EditTask {
  return { prompt: "make the invoices table header bold", context: { target: { file: "src/App.tsx", line: 1 } }, openRun, ...extra };
}

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-open-run-"));
  mkdirSync(join(root, "src/billing"), { recursive: true });
  writeFileSync(join(root, "src/billing/InvoicesPage.tsx"), 'import "./InvoicesPage.css";\nexport const InvoicesPage = () => <h1>Invoices</h1>;\n');
  writeFileSync(join(root, "src/billing/InvoicesPage.css"), "h1 { color: black; }\n");
  writeFileSync(join(root, "src/App.tsx"), 'import "./App.css";\nexport const App = () => <main />;\n');
  writeFileSync(join(root, "src/App.css"), "main { padding: 0; }\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("parseOpenPlan", () => {
  it("reads PLAN lines in order, each file once, with screen and why", () => {
    const plan = parseOpenPlan(
      [
        "Here is my plan:",
        "PLAN: src/billing/InvoicesPage.tsx | /invoices | bold table header",
        "- PLAN: `./src/billing/InvoicesPage.tsx` | /invoices | again",
        "plan: src\\App.tsx | * | shared footer",
        "Something else",
      ].join("\n"),
    );
    expect(plan).toEqual({
      items: [
        { file: "src/billing/InvoicesPage.tsx", screen: "/invoices", why: "bold table header" },
        { file: "src/App.tsx", screen: "*", why: "shared footer" },
      ],
    });
  });

  it("drops paths outside the project and answers undefined with no plan line", () => {
    expect(parseOpenPlan("PLAN: /etc/passwd | | x\nPLAN: ../other/App.tsx | | y")).toBeUndefined();
    expect(parseOpenPlan("I will make the header bold.")).toBeUndefined();
  });

  it("round-trips through formatOpenPlan", () => {
    const plan = { items: [{ file: "src/App.tsx", screen: "*", why: "footer" }, { file: "src/main.tsx" }] };
    expect(parseOpenPlan(formatOpenPlan(plan))).toEqual(plan);
  });
});

describe("plan → scope", () => {
  it("is the plan's files plus the stylesheets they import", () => {
    const plan = { items: [{ file: "src/billing/InvoicesPage.tsx", screen: "/invoices" }] };
    expect(openPlanScope(plan, root)).toEqual(["src/billing/InvoicesPage.tsx", "src/billing/InvoicesPage.css"]);
    expect(openPlanScope(plan)).toEqual(["src/billing/InvoicesPage.tsx"]);
  });

  it("scopes an open run with a plan, before the rules that make a run open", () => {
    const plan = { items: [{ file: "src/App.tsx", screen: "*", why: "footer on every screen" }] };
    // An approved Plan-first plan or an image would make an element edit open; an open run with a plan stays scoped.
    const task = openTask({ ...SCREENS, plan }, { plan: { steps: ["one"] }, images: [{ mediaType: "image/png", data: "AAAA" }] });
    expect(scopedFiles(task, root)).toEqual(["src/App.tsx", "src/App.css"]);
    expect(editModeFor(task, root)).toBe("scoped");
  });

  it("runs open while it has no plan, and when the task forces the open mode", () => {
    expect(scopedFiles(openTask(SCREENS), root)).toBeUndefined();
    const plan = { items: [{ file: "src/App.tsx" }] };
    expect(scopedFiles(openTask({ ...SCREENS, plan }, { mode: "open" }), root)).toBeUndefined();
  });

  it("names the screens a plan changes, every screen first", () => {
    const plan = {
      items: [
        { file: "a.tsx", screen: "/invoices" },
        { file: "b.tsx", screen: "*" },
        { file: "c.tsx", screen: "/invoices" },
      ],
    };
    expect(planScreens(plan)).toEqual(["*", "/invoices"]);
    expect(describeOpenPlan(plan)).toEqual(["a.tsx (/invoices)", "b.tsx (every screen)", "c.tsx (/invoices)"]);
  });
});

describe("planOpenRun", () => {
  it("asks for the plan with the screen list, hands it on first, and targets its first file", async () => {
    const asked: string[] = [];
    const seen: string[][] = [];
    const planned = await planOpenRun(
      openTask(SCREENS),
      async (prompt) => {
        asked.push(prompt);
        return "PLAN: src/billing/InvoicesPage.tsx | /invoices | bold header";
      },
      (plan) => seen.push(describeOpenPlan(plan)),
    );
    expect(asked[0]).toContain("Designer's request: make the invoices table header bold");
    expect(asked[0]).toContain("- /invoices (Invoices): src/billing/InvoicesPage.tsx [in focus, on the canvas]");
    expect(asked[0]).toContain("Shared by every screen (the app shell): src/App.tsx.");
    expect(asked[0]).toContain("PLAN: <file> | <screen route, or * for every screen> | <why, a few words>");
    expect(seen).toEqual([["src/billing/InvoicesPage.tsx (/invoices): bold header"]]);
    expect(planned.context.target).toEqual({ file: "src/billing/InvoicesPage.tsx", line: 1 });
    expect(scopedFiles(planned, root)).toEqual(["src/billing/InvoicesPage.tsx", "src/billing/InvoicesPage.css"]);
  });

  it("fails with nothing changed when the answer has no plan", async () => {
    await expect(planOpenRun(openTask(SCREENS), async () => "I'd bold it.")).rejects.toBeInstanceOf(OpenPlanMissing);
  });

  it("describes an app with no router by its entry and what it imports", () => {
    const prompt = buildOpenPlanPrompt({ prompt: "x", openRun: { screens: [], entry: ["src/main.tsx", "src/App.tsx"] } });
    expect(prompt).toContain("This app has no router: its entry is src/main.tsx, which imports src/App.tsx.");
    expect(prompt).toContain("PLAN: <file> | | <why, a few words>");
  });

  it("leaves a task with no open run alone", async () => {
    const task: EditTask = { prompt: "x", context: { target: { file: "a.tsx", line: 2 } } };
    expect(await planOpenRun(task, async () => "")).toBe(task);
  });
});

describe("an open run's edit", () => {
  it("is told its screens and plan instead of a selected element", () => {
    const plan = { items: [{ file: "src/billing/InvoicesPage.tsx", screen: "/invoices", why: "bold header" }] };
    const text = buildEditPrompt(
      openTask({ ...SCREENS, plan }, { context: { target: { file: "src/billing/InvoicesPage.tsx", line: 1 }, tokens: [{ name: "--ink", value: "#111" }] } }),
      {
        scopedFiles: ["src/billing/InvoicesPage.tsx"],
      },
    );
    expect(text).toContain("Nothing is selected: find what to change yourself.");
    expect(text).toContain("- src/billing/InvoicesPage.tsx (/invoices): bold header");
    expect(text).toContain("- --ink: #111");
    expect(text).not.toContain("Selected element:");
  });

  it("writes outside its plan only through the wider-search escape", async () => {
    const plan = { items: [{ file: "src/billing/InvoicesPage.tsx", screen: "/invoices" }] };
    const attempts: Array<{ mode: string; files?: string[] }> = [];
    const result = await runWithModes(openTask({ ...SCREENS, plan }), { cwd: root }, async (a) => {
      attempts.push({ mode: a.mode, ...(a.files ? { files: a.files } : {}) });
      return a.mode === "scoped" ? { changedFiles: [], summary: `${WIDER_MARKER}: src/App.tsx` } : { changedFiles: ["src/App.tsx"], summary: "done" };
    });
    expect(attempts).toEqual([{ mode: "scoped", files: ["src/billing/InvoicesPage.tsx", "src/billing/InvoicesPage.css"] }, { mode: "open" }]);
    expect(result.widened).toBe(true);
  });
});
