import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { casingProblems, parseStyleGuide, readStyleGuide, reviewCopy, STYLE_GUIDE_FILE } from "./copy.js";

const BEFORE = `export function Empty() {
  return (
    <section>
      <h2>No invoices</h2>
    </section>
  );
}
`;
const FILE = "src/Empty.tsx";
const step = (markup: string, styleGuide?: string) => ({
  frames: [],
  diff: { before: { [FILE]: BEFORE }, after: { [FILE]: BEFORE.replace("      <h2>No invoices</h2>", `      <h2>No invoices</h2>\n${markup}`) } },
  ...(styleGuide !== undefined ? { project: { styleGuide } } : {}),
});

describe("style guide rules (#455)", () => {
  it("reads banned phrases and their severity, leaving the suggested alternative out", () => {
    const rules = parseStyleGuide(`# Voice
We write like a person.

- Never say "click here"; say what happens.
- Don't use "utilize", use "use".
- Avoid "simply" and "just".
* Never use "OK", "Okay" or "Yes" on a confirm button
`);
    expect(rules).toEqual([
      expect.objectContaining({ kind: "banned", phrases: ["click here"], severity: "blocking", line: 4 }),
      expect.objectContaining({ kind: "banned", phrases: ["utilize"], severity: "blocking" }),
      expect.objectContaining({ kind: "banned", phrases: ["simply", "just"], severity: "advice" }),
      expect.objectContaining({ kind: "banned", phrases: ["OK", "Okay", "Yes"], severity: "blocking" }),
    ]);
  });

  it("reads casing rules with their scope", () => {
    expect(parseStyleGuide("- Buttons use sentence case.\n- Headings must be in Title Case.\n- Use sentence case.\n- Never use title case.")).toEqual([
      expect.objectContaining({ kind: "case", casing: "sentence", scope: "button", severity: "advice" }),
      expect.objectContaining({ kind: "case", casing: "title", scope: "heading", severity: "blocking" }),
      expect.not.objectContaining({ scope: expect.anything() }),
    ]);
    // "title" in "title case" doesn't make it a headings-only rule.
    expect(parseStyleGuide("- Use title case.")).toEqual([expect.not.objectContaining({ scope: expect.anything() })]);
    expect(parseStyleGuide("- Use title case.")[0]).toMatchObject({ kind: "case", casing: "title" });
  });

  it("checks casing, allowing acronyms and words after a full stop", () => {
    expect(casingProblems("Save Changes", "sentence")).toEqual(["Changes"]);
    expect(casingProblems("Export to PDF", "sentence")).toEqual([]);
    expect(casingProblems("Saved. Undo", "sentence")).toEqual([]);
    expect(casingProblems("Pay the invoice", "title")).toEqual(["invoice"]);
    expect(casingProblems("Pay the Invoice", "title")).toEqual([]);
  });
});

describe("copy critic (#455)", () => {
  const guide = '- Never say "click here".\n- Buttons use sentence case.';

  it('flags a changed string that says "click here", blocking', () => {
    const findings = reviewCopy(step(`      <p>To pay, <a href="/pay">click here</a>.</p>`, guide));
    expect(findings).toEqual([expect.objectContaining({ critic: "copy", severity: "blocking", rule: "banned-phrase", file: FILE, line: 5 })]);
    expect(findings[0]!.message).toContain("click here");
    expect(findings[0]!.message).toContain(STYLE_GUIDE_FILE);
  });

  it("reads attribute strings and multi-line element text", () => {
    expect(reviewCopy(step(`      <button aria-label="Click here to pay" />`, guide))).toEqual([expect.objectContaining({ rule: "banned-phrase" })]);
    expect(reviewCopy(step(`      <p>\n        Click here to start\n      </p>`, guide))).toEqual([
      expect.objectContaining({ rule: "banned-phrase", line: 6 }),
    ]);
  });

  it("applies a scoped casing rule only to that kind of element, as advice", () => {
    expect(reviewCopy(step(`      <button onClick={() => go()}>Create Invoice</button>`, guide))).toEqual([
      expect.objectContaining({ rule: "sentence-case", severity: "advice" }),
    ]);
    expect(reviewCopy(step(`      <p>Create Invoice</p>`, guide))).toEqual([]);
  });

  it("finds nothing without a style guide, or in lines the step didn't add", () => {
    expect(reviewCopy(step(`      <p>Click here</p>`))).toEqual([]);
    expect(reviewCopy(step(`      <p>Click here</p>`, ""))).toEqual([]);
    expect(reviewCopy({ frames: [], diff: { before: { [FILE]: BEFORE }, after: { [FILE]: BEFORE } }, project: { styleGuide: guide } })).toEqual([]);
  });

  it("doesn't read code as copy", () => {
    expect(reviewCopy(step(`      {count > 0 && <Badge n={count} />}`, '- Never say "Badge".'))).toEqual([]);
  });
});

describe("readStyleGuide", () => {
  it("reads inspa/style.md, and is undefined when there is none", () => {
    const root = mkdtempSync(path.join(tmpdir(), "inspa-style-"));
    try {
      expect(readStyleGuide(root)).toBeUndefined();
      mkdirSync(path.join(root, "inspa"));
      writeFileSync(path.join(root, STYLE_GUIDE_FILE), '- Never say "click here".\n');
      expect(readStyleGuide(root)).toContain("click here");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
