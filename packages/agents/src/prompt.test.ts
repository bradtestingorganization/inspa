/** The provider-neutral edit prompt (#1081): every adapter (claude, openai, cursor) sends this text. */
import { describe, expect, it } from "vitest";
import type { EditTask } from "./adapter.js";
import { buildEditPrompt, describeAlso, describeScope } from "./prompt.js";

/** One task that exercises every block of the prompt: history, scope, also, variant, images, asset. */
const FULL: EditTask = {
  prompt: "make the title bigger",
  context: {
    target: { file: "src/App.tsx", line: 6, column: 5, component: "App" },
    props: { className: "app" },
    surroundingSource: "<main>\n  <h1>Invoices</h1>\n</main>",
    surroundingStartLine: 5,
    tokens: [{ name: "--color-accent", value: "#4f46e5", file: "src/tokens.css" }],
    scope: { kind: "component", component: "Title", instance: "src/App.tsx:6:5", definition: "src/Title.tsx:3:1", uses: 4 },
    also: [
      { target: { file: "src/Footer.tsx", line: 12, component: "Footer" }, props: { id: "f" }, surroundingSource: "<h2>Total</h2>", surroundingStartLine: 12 },
    ],
  },
  variant: 1,
  variantCount: 3,
  direction: { name: "Bold", changes: ["font-size 16→24 (--text-xl)", "weight 600"] },
  history: [
    {
      prompt: "tighten the table",
      src: "src/Table.tsx:10",
      component: "InvoiceTable",
      files: ["src/Table.tsx"],
      summary: "Smaller row padding",
      diff: "-  padding: 16px\n+  padding: 8px",
    },
  ],
  images: [{ mediaType: "image/png", data: "iVBORw0KGgo=" }],
  asset: { path: "src/assets/logo.svg", importHint: 'Import it: import logo from "./assets/logo.svg";' },
};

describe("edit prompt (#1081)", () => {
  it("is byte-for-byte the same full prompt (history, scope, also, variant, images, asset)", () => {
    expect(buildEditPrompt(FULL)).toMatchSnapshot();
  });

  it("lists the designer's answers from earlier in the run and says not to ask again (#1201)", () => {
    const base: EditTask = { prompt: "bolder header", context: { target: { file: "src/App.tsx", line: 6 } } };
    expect(buildEditPrompt(base)).not.toContain("do not ask these questions again");
    const prompt = buildEditPrompt({ ...base, answers: [{ question: "Bold or caps?", answer: "Caps" }] });
    expect(prompt).toContain("Earlier in this run you asked the designer, and they answered. Use these answers; do not ask these questions again:");
    expect(prompt).toContain("- Q: Bold or caps?\n  A: Caps");
    // Before the element, right after the request: the agent reads it before it decides to ask.
    expect(prompt.indexOf("Q: Bold or caps?")).toBeLessThan(prompt.indexOf("Selected element"));
    // A warm session's follow-up message carries it too (the retry may be a new call in the same conversation).
    expect(buildEditPrompt({ ...base, answers: [{ question: "Bold or caps?", answer: "Caps" }] }, { followUp: { tokensChanged: false } })).toContain("A: Caps");
  });

  it("builds a prompt with the element context, tokens and variant", () => {
    const prompt = buildEditPrompt({
      prompt: "make the title bigger",
      context: {
        target: { file: "src/App.tsx", line: 6, component: "App" },
        props: { className: "app" },
        surroundingSource: "<main>\n  <h1>Invoices</h1>",
        surroundingStartLine: 5,
        tokens: [{ name: "--color-accent", value: "#4f46e5", file: "src/tokens.css" }],
      },
      variant: 1,
      variantCount: 3,
    });
    expect(prompt).toContain("Designer's request: make the title bigger");
    expect(prompt).toContain("Selected element: <App> src/App.tsx:6");
    expect(prompt).toContain('Props: {"className":"app"}');
    expect(prompt).toContain("    6    <h1>Invoices</h1>");
    expect(prompt).toContain("- --color-accent: #4f46e5 (src/tokens.css)");
    expect(prompt).toContain("option 2 of 3");
  });

  it("the prompt lists every other element, with its source, and asks for all of them", () => {
    const prompt = buildEditPrompt({
      prompt: "same padding",
      context: {
        target: { file: "src/App.tsx", line: 6 },
        also: [{ target: { file: "src/App.tsx", line: 12, component: "App" }, surroundingSource: "<p>3 invoices due</p>", surroundingStartLine: 12 }],
      },
    });
    expect(prompt).toContain("The designer selected 2 elements");
    expect(prompt).toContain("EVERY one of them");
    expect(prompt).toContain("2. <App> src/App.tsx:12");
    expect(prompt).toContain("<p>3 invoices due</p>");
    expect(describeAlso(undefined)).toEqual([]);
    // A single selection's prompt is unchanged.
    expect(buildEditPrompt({ prompt: "x", context: { target: { file: "src/App.tsx", line: 6 } } })).not.toContain("selected 2");
  });

  it("describeScope for 'component' says every use changes; nothing without a scope", () => {
    const lines = describeScope({ kind: "component", component: "Button", definition: "src/components/Button.tsx:10:10", uses: 1 });
    expect(lines.join("\n")).toContain("THE <Button> COMPONENT itself (src/components/Button.tsx:10:10)");
    expect(lines.join("\n")).toContain("every use (1 use in the app)");
    expect(describeScope(undefined)).toEqual([]);
    // A page is used once, by its route: "only this use" and the page are the same thing.
    const page = { kind: "instance" as const, component: "Home", instance: "src/App.tsx:15:9", definition: "src/Home.tsx:3:5" };
    expect(describeScope({ ...page, uses: 1 }).join(" ")).toContain("without asking");
    expect(describeScope({ ...page, uses: 2 }).join(" ")).toContain("Do not edit the shared component");
  });
});
