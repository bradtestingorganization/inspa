import type { CriticDomNode } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { reviewAccessibility } from "./accessibility.js";

const BEFORE = `export function Row() {
  return (
    <div className="row">
      <span>Invoice 42</span>
    </div>
  );
}
`;
const FILE = "src/Row.tsx";
const add = (markup: string) => BEFORE.replace("      <span>Invoice 42</span>", `      <span>Invoice 42</span>\n${markup}`);
const review = (markup: string, dom?: CriticDomNode[]) =>
  reviewAccessibility({
    frames: dom ? [{ route: "/invoices", states: ["Data"], screenshots: [], dom }] : [],
    diff: { before: { [FILE]: BEFORE }, after: { [FILE]: add(markup) } },
  });

describe("accessibility critic: source (#455)", () => {
  it("blocks an icon-only button with no accessible name", () => {
    const findings = review(`      <button onClick={() => remove(id)}>\n        <TrashIcon />\n      </button>`);
    expect(findings).toEqual([expect.objectContaining({ critic: "accessibility", severity: "blocking", rule: "missing-name", file: FILE, line: 5 })]);
  });

  it("blocks a self-closing IconButton and an empty link", () => {
    expect(review(`      <IconButton icon={Trash} onClick={go} />`)).toEqual([expect.objectContaining({ rule: "missing-name", severity: "blocking" })]);
    expect(review(`      <a href="/next"><ArrowIcon /></a>`)).toEqual([expect.objectContaining({ rule: "missing-name" })]);
  });

  it("accepts a name from aria-label, title, text, a nested label or an expression it can't read", () => {
    for (const ok of [
      `      <button aria-label="Delete" onClick={go}><TrashIcon /></button>`,
      `      <button title="Delete"><TrashIcon /></button>`,
      `      <button onClick={go}>Delete</button>`,
      `      <button><TrashIcon /> <span className="sr-only">Delete</span></button>`,
      `      <button><svg aria-label="Delete" /></button>`,
      `      <button>{t("delete")}</button>`,
      `      <button {...props}><TrashIcon /></button>`,
      `      <IconButton label="Delete" icon={Trash} />`,
    ]) {
      expect(review(ok), ok).toEqual([]);
    }
  });

  it('blocks an image without alt, but not alt="" (decorative) or aria-hidden', () => {
    expect(review(`      <img src="/logo.png" />`)).toEqual([expect.objectContaining({ rule: "missing-alt", severity: "blocking" })]);
    expect(review(`      <img src="/logo.png" alt="" />`)).toEqual([]);
    expect(review(`      <img src="/logo.png" aria-hidden="true" />`)).toEqual([]);
  });

  it("only advises on an input with no label in sight", () => {
    expect(review(`      <input type="text" />`)).toEqual([expect.objectContaining({ rule: "missing-label", severity: "advice" })]);
    expect(review(`      <label>Amount <input type="text" /></label>`)).toEqual([]);
    expect(review(`      <input id="amount" type="text" />`)).toEqual([]);
    expect(review(`      <input type="hidden" name="x" />`)).toEqual([]);
  });

  it("ignores elements the step didn't touch", () => {
    const old = BEFORE.replace("<span>Invoice 42</span>", "<button><TrashIcon /></button>");
    const after = old.replace('className="row"', 'className="row dense"');
    expect(reviewAccessibility({ frames: [], diff: { before: { [FILE]: old }, after: { [FILE]: after } } })).toEqual([]);
  });

  it("blocks a contrast failure in a style the step changed", () => {
    const css = ".pill {\n  color: #999;\n  background: #fff;\n}\n";
    const findings = reviewAccessibility({ frames: [], diff: { before: { "src/Pill.css": ".pill {}\n" }, after: { "src/Pill.css": css } } });
    expect(findings).toEqual([expect.objectContaining({ rule: "contrast", severity: "blocking", file: "src/Pill.css" })]);
    expect(findings[0]!.message).toContain("needs 4.5:1");
  });
});

describe("accessibility critic: DOM snapshot (#455)", () => {
  const node = (over: Partial<CriticDomNode>): CriticDomNode => ({ selector: ".row > button", tag: "button", role: "button", ...over });

  it("blocks a changed element with no name, merged with the same source finding", () => {
    const findings = review(`      <button><TrashIcon /></button>`, [node({ src: `${FILE}:5:7`, name: "", missingLabel: true })]);
    expect(findings).toEqual([expect.objectContaining({ rule: "missing-name", line: 5, selector: ".row > button" })]);
  });

  it("blocks low contrast on a changed element and skips unchanged ones", () => {
    const low = { color: "rgb(153, 153, 153)", backgrounds: ["rgb(255, 255, 255)"], fontSize: "14px", fontWeight: "400" };
    const findings = review(`      <span className="pill">Overdue</span>`, [
      node({ tag: "span", role: "generic", src: `${FILE}:5:7`, text: "Overdue", contrast: low, selector: ".pill" }),
      node({ tag: "span", role: "generic", src: `${FILE}:4:7`, text: "Invoice 42", contrast: low, selector: ".row span" }),
    ]);
    expect(findings).toEqual([expect.objectContaining({ rule: "contrast", severity: "blocking", selector: ".pill", line: 5 })]);
    expect(findings[0]!.message).toMatch(/2\.85:1.*needs 4\.5:1/);
  });

  it("reviews a node the check pass marked changed even without a source", () => {
    const findings = reviewAccessibility({
      frames: [{ route: "/", states: [], screenshots: [], dom: [{ selector: "img.hero", tag: "img", role: "img", name: "", changed: true }] }],
      diff: { before: {}, after: {} },
    });
    expect(findings).toEqual([expect.objectContaining({ rule: "missing-alt", selector: "img.hero" })]);
  });
});
