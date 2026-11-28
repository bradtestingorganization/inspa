import { describe, expect, it } from "vitest";
import { buildClaudePrompt, describeMarks, type EditTask } from "../index.js";

describe("drawn marks in the agent prompt (#734)", () => {
  const marks: NonNullable<EditTask["context"]["marks"]> = [
    { n: 1, kind: "box", src: "src/billing/InvoiceTable.tsx:15:11", component: "InvoiceTable", tag: "th" },
    { n: 2, kind: "arrow", src: "src/billing/InvoicesPage.tsx:12:7", component: "Button", tag: "button" },
    { n: 3, kind: "note", text: "more room here", src: "src/App.tsx:4:7", tag: "h1" },
    { n: 4, kind: "pen" },
  ];

  it("lists each mark with the element it is on, numbered as on the screenshot", () => {
    expect(describeMarks(undefined)).toEqual([]);
    const lines = describeMarks(marks);
    expect(lines[1]).toContain("drew 4 marks");
    expect(lines.slice(2)).toEqual([
      "1. Box on <InvoiceTable> src/billing/InvoiceTable.tsx:15:11",
      "2. Arrow pointing at <Button> src/billing/InvoicesPage.tsx:12:7",
      '3. Note on <h1> src/App.tsx:4:7: "more room here"',
      "4. Freehand mark (not on a source element)",
    ]);
  });

  it("goes into Claude's prompt after the element", () => {
    const prompt = buildClaudePrompt({ prompt: "make this bigger", context: { target: { file: "src/App.tsx", line: 4 }, marks } });
    expect(prompt).toContain("1. Box on <InvoiceTable> src/billing/InvoiceTable.tsx:15:11");
    expect(prompt.indexOf("Designer's request")).toBeLessThan(prompt.indexOf("drew 4 marks"));
  });
});
