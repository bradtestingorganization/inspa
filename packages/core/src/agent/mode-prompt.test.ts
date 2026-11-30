// Scoped mode (#1370) in the edit prompt. The rest of mode's tests moved with mode.ts to @inspa/agents (#200); these two
// stay here until prompt.ts moves too.
import { describe, expect, it } from "vitest";
import { scopedInstructions, WIDER_MARKER } from "./mode.js";
import { buildEditPrompt } from "./prompt.js";
import type { EditTask } from "./types.js";

const task = (over: Partial<EditTask> = {}, context: Partial<EditTask["context"]> = {}): EditTask => ({
  prompt: "more padding",
  context: { target: { file: "src/billing/InvoiceTable.tsx", line: 12, column: 5, component: "InvoiceTable" }, ...context },
  ...over,
});

describe("the scoped prompt (#1370)", () => {
  it("names the only files, says not to search, and how to ask for more", () => {
    expect(scopedInstructions(["src/a.tsx"])[0]).toBe("This is a scoped edit. You may read and edit only this file: src/a.tsx.");
    const prompt = buildEditPrompt(task(), { scopedFiles: ["src/a.tsx", "src/a.css"] });
    expect(prompt).toContain("You may read and edit only these files: src/a.tsx, src/a.css.");
    expect(prompt).toContain("do not search the project");
    expect(prompt).toContain(`${WIDER_MARKER}: <the file or the thing you need>`);
    // The limits come right after the request, before the element.
    expect(prompt.indexOf("This is a scoped edit")).toBeGreaterThan(prompt.indexOf("Designer's request:"));
    expect(prompt.indexOf("This is a scoped edit")).toBeLessThan(prompt.indexOf("Selected element:"));
    // Without options the prompt is the plain one.
    expect(buildEditPrompt(task())).not.toContain("scoped edit");
  });

  it("the open retry says why it runs again and which files may be half done", () => {
    const prompt = buildEditPrompt(task(), { retry: { reason: "src/tokens.css", wrote: ["src/a.tsx"] } });
    expect(prompt).toContain("A first attempt limited to the element's own files could not finish (src/tokens.css). You now have the whole project");
    expect(prompt).toContain("already edited src/a.tsx and may have left it half done");
    expect(buildEditPrompt(task(), { retry: { reason: "it hit the limit of 6 turns", wrote: [] } })).not.toContain("half done");
  });
});
