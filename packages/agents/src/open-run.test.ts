import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EditTask } from "./adapter.js";
import { scopedFiles } from "./mode.js";
import {
  buildOpenPlanPrompt,
  describeOpenPlan,
  describeOpenRun,
  formatOpenPlan,
  parseDrawing,
  parseOpenPlan,
  planOpenRun,
  planScreens,
  planTurns,
  withFirstPages,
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
  it("reads the route alone when the agent copies the screen's label from the prompt", () => {
    const screens = ["/ (Home)", "/settings (Settings)", "Home (/)", "* (every screen)", "/users/:id", "`/a`, `/b`"];
    const plan = parseOpenPlan(screens.map((s, i) => `PLAN: src/${i}.tsx | ${s} | why`).join("\n"));
    expect(plan?.items.map((i) => i.screen)).toEqual(["/", "/settings", "/", "*", "/users/:id", "/a"]);
  });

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

describe("a plan", () => {
  it("guides the edit but never limits it: new files and any other file stay open", () => {
    const plan = { items: [{ file: "src/App.tsx", screen: "*", why: "footer on every screen" }] };
    expect(scopedFiles(openTask({ ...SCREENS, plan }), root)).toBeUndefined();
    expect(scopedFiles(openTask(SCREENS), root)).toBeUndefined();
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
  });

  it("goes on without a plan when the answer has none", async () => {
    const task = openTask(SCREENS);
    expect(await planOpenRun(task, async () => "I'd bold it.")).toBe(task);
  });

  it("names the saved context, and gives the plan step the turns to read it", () => {
    const contextFiles = [{ path: ".inspa/context/Kickoff.vtt", kind: "transcript", title: "Kickoff", start: "Ana: overdue first" }] as const;
    const task = { ...openTask(SCREENS), contextFiles: [...contextFiles] };
    expect(buildOpenPlanPrompt(task)).toContain('- .inspa/context/Kickoff.vtt: a call transcript, "Kickoff". It begins: "Ana: overdue first"');
    expect(planTurns(task)).toEqual({ turns: 20 });
    expect(buildOpenPlanPrompt(openTask(SCREENS))).not.toContain("saved context");
    expect(planTurns(openTask(SCREENS))).toEqual({});
  });

  it("tells an agent in a new project to make the first page at /, with its route", () => {
    const prompt = buildOpenPlanPrompt({ prompt: "A bakery", openRun: { screens: [], entry: ["src/main.tsx", "src/App.tsx"], emptyRouter: "src/App.tsx" } });
    expect(prompt).toContain("has no pages yet");
    expect(prompt).toContain('<Route path="/"> in src/App.tsx');
    expect(prompt).not.toContain("add that too");
  });

  it("is told the open comments, to act on only when asked", () => {
    const lines = describeOpenRun({ screens: [], comments: ["#1 Bigger title (src/Home.tsx:4:5, route /)"] }).join("\n");
    expect(lines).toMatch(/only when the request is about the comments:\n- #1 Bigger title/);
    expect(describeOpenRun({ screens: [] }).join("\n")).not.toContain("Comments");
  });

  it("describes an app with no router by its entry and what it imports", () => {
    const prompt = buildOpenPlanPrompt({ prompt: "x", openRun: { screens: [], entry: ["src/main.tsx", "src/App.tsx"] } });
    expect(prompt).not.toContain("This is option");
    // One of three plans its own version, not all three.
    expect(buildOpenPlanPrompt({ prompt: "try three versions", variant: 1, variantCount: 3 })).toContain(
      "This is option 2 of 3. The other options are being made separately",
    );
    expect(prompt).toContain("This app has no routes yet: its entry is src/main.tsx, which imports src/App.tsx.");
    expect(prompt).toContain("a new screen gets its own route");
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
});

describe("withFirstPages", () => {
  it("says which pages there are now, not that there are none", () => {
    const plan = {
      items: [
        { file: "src/pages/Home.tsx", screen: "/" },
        { file: "src/pages/Home.css", screen: "/" },
        { file: "src/App.tsx", screen: "*" },
      ],
    };
    const now = withFirstPages({ screens: [], emptyRouter: "src/App.tsx", plan });
    expect(now).toEqual({ screens: [{ route: "/", file: "src/pages/Home.tsx" }], plan });
    expect(buildEditPrompt(openTask(now))).not.toContain("has no pages yet");
  });
});

describe("parseDrawing", () => {
  it("reads the drawing, fenced or not, and takes px and null for what they mean", () => {
    const said = 'DRAWING: {"headline":"wider","change":[{"id":"a","w":"300px","fill":null}]}';
    for (const reply of [said, `Here it is:\n**DRAWING**: \n\`\`\`json\n${said.slice(9)}\n\`\`\``])
      expect(parseDrawing(reply)).toEqual({ headline: "wider", change: [{ id: "a", w: 300 }], remove: [], add: [] });
  });

  it("is nothing for a plan, and an error for a drawing that can't be read", () => {
    expect(parseDrawing("PLAN: src/App.tsx | / | the drawing")).toBeUndefined();
    expect(() => parseDrawing('DRAWING: {"change": [')).toThrow("Try again");
  });
});
