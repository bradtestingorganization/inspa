import { describe, expect, it } from "vitest";
import { checkLabel, checkMarks, checkSummary, chipText, designCheck, isIntentional, shortValue } from "./designCheckModel.js";
import { auditPage } from "./pageAuditModel.js";
import { MAX_CHECK_MARKS, type AuditElement } from "./protocol.js";

const TOKENS = [
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--color-accent", value: "#4f46e5", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
  { name: "--space-4", value: "16px", file: "src/tokens.css" },
];

const HEADER = "src/layout/PageHeader.tsx:14:9";
const TABLE = "src/billing/Table.tsx:9:11";

const ELEMENTS: AuditElement[] = [
  { src: HEADER, component: "PageHeader", tag: "h1", count: 1, values: { color: "rgb(79, 70, 230)", "padding-top": "13px", "padding-right": "13px", "padding-bottom": "13px", "padding-left": "13px" } },
  { src: TABLE, component: "Table", tag: "td", count: 3, values: { "padding-left": "10px", "margin-top": "60px" } },
  // On the system: never an item.
  { src: "src/App.tsx:3:5", component: "App", tag: "main", count: 1, values: { "padding-top": "16px", color: "rgb(14, 15, 18)" } },
];

describe("designCheck (#1376)", () => {
  it("lists one item per off-system value, with the label its tag shows and the token to use", () => {
    const view = designCheck(ELEMENTS, TOKENS);
    expect(view.open.map((i) => [i.id, i.label, i.fix?.value])).toEqual([
      [`color|${HEADER}|color`, "#4f46e6 → color-accent", "var(--color-accent)"],
      [`spacing|${TABLE}|padding-left`, "10px → space-2", "var(--space-2)"],
      [`spacing|${TABLE}|margin-top`, "60px → space-4", "var(--space-4)"],
      [`spacing|${HEADER}|padding`, "13px → space-3", "var(--space-3)"],
    ]);
    expect(view.intentional).toEqual([]);
    expect(view.srcs).toEqual([TABLE, HEADER]);
    // The count is Page audit's: the two lists never disagree.
    expect(view.open).toHaveLength(auditPage(ELEMENTS, TOKENS).offSystem);
  });

  it("Fix all takes every near token as one batch and leaves far ones to be fixed one at a time", () => {
    const view = designCheck(ELEMENTS, TOKENS);
    expect(view.far).toBe(1); // 60px is far from 16px
    expect(view.fixAll.count).toBe(3);
    expect(view.fixAll.groups.map((g) => [g.src, g.changes.map((c) => `${c.prop}: ${c.value}`)])).toEqual([
      [HEADER, ["color: var(--color-accent)", "padding: var(--space-3)"]],
      [TABLE, ["padding-left: var(--space-2)"]],
    ]);
  });

  it("moves what is marked as intentional out of the count, by kind", () => {
    const view = designCheck(ELEMENTS, TOKENS, { [HEADER]: ["spacing"], [TABLE]: ["*"] });
    expect(view.open.map((i) => i.id)).toEqual([`color|${HEADER}|color`]);
    expect(view.intentional.map((i) => i.id)).toEqual([`spacing|${TABLE}|padding-left`, `spacing|${TABLE}|margin-top`, `spacing|${HEADER}|padding`]);
    expect(view.intentional.every((i) => i.intentional)).toBe(true);
    expect(view.fixAll.count).toBe(1);
    expect(view.far).toBe(0);
    // The lookup still covers every element with a finding (so an Undo is seen).
    expect(view.srcs).toEqual([TABLE, HEADER]);
    expect(isIntentional({ a: ["color"] }, "a", "spacing")).toBe(false);
    expect(isIntentional({}, "a", "spacing")).toBe(false);
  });

  it("moves one allowed value out of the count when the server lists it as kind=value (team rules, #1496)", () => {
    const all = designCheck(ELEMENTS, TOKENS);
    const one = all.open.find((i) => i.src === TABLE && i.prop === "margin-top")!;
    // Every value found is sent for the server to judge.
    expect(all.values).toContainEqual({ src: one.src, kind: one.kind, value: one.value });
    const view = designCheck(ELEMENTS, TOKENS, { [TABLE]: [`${one.kind}=${one.value}`] });
    expect(view.intentional.map((i) => i.id)).toEqual([one.id]);
    expect(view.open).toHaveLength(all.open.length - 1);
    // Another value of the same kind on the same element still counts.
    expect(view.open.map((i) => i.id)).toContain(`spacing|${TABLE}|padding-left`);
    expect(isIntentional({ a: ["spacing=13px"] }, "a", "spacing", "13px")).toBe(true);
    expect(isIntentional({ a: ["spacing=13px"] }, "a", "spacing", "12px")).toBe(false);
    expect(isIntentional({ a: ["spacing=13px"] }, "a", "spacing")).toBe(false);
  });

  it("leaves contrast failures to Page audit", () => {
    const view = designCheck([{ src: "src/App.tsx:5:7", component: "App", tag: "p", count: 1, values: {}, contrast: { color: "rgb(200, 200, 200)", backgrounds: ["rgb(255, 255, 255)"], fontSize: "14px", fontWeight: "400" } }], TOKENS);
    expect(view.open).toEqual([]);
    expect(view.srcs).toEqual([]);
  });
});

describe("check marks and copy", () => {
  it("one mark per open item: the longhand the overlay verifies and the fix it previews", () => {
    const marks = checkMarks(designCheck(ELEMENTS, TOKENS).open);
    expect(marks).toEqual([
      { id: `color|${HEADER}|color`, src: HEADER, prop: "color", from: "rgb(79, 70, 230)", label: "#4f46e6 → color-accent", fix: { prop: "color", value: "var(--color-accent)" } },
      { id: `spacing|${TABLE}|padding-left`, src: TABLE, prop: "padding-left", from: "10px", label: "10px → space-2", fix: { prop: "padding-left", value: "var(--space-2)" } },
      { id: `spacing|${TABLE}|margin-top`, src: TABLE, prop: "margin-top", from: "60px", label: "60px → space-4", fix: { prop: "margin-top", value: "var(--space-4)" } },
      // All four sides agree: the fix writes the shorthand, the overlay checks one side.
      { id: `spacing|${HEADER}|padding`, src: HEADER, prop: "padding-top", from: "13px", label: "13px → space-3", fix: { prop: "padding", value: "var(--space-3)" } },
    ]);
  });

  it("caps the marks", () => {
    const many: AuditElement[] = Array.from({ length: MAX_CHECK_MARKS + 5 }, (_, i) => ({ src: `src/Row.tsx:${i + 1}:3`, component: "Row", tag: "li", count: 1, values: { "padding-left": "13px" } }));
    const view = designCheck(many, TOKENS);
    expect(view.open).toHaveLength(MAX_CHECK_MARKS + 5);
    expect(checkMarks(view.open)).toHaveLength(MAX_CHECK_MARKS);
  });

  it("writes the chip, the labels and the summary", () => {
    expect(chipText(0)).toBe("On system");
    expect(chipText(3)).toBe("3 off-system");
    expect(shortValue("color", "rgba(18, 52, 86, 0.5)")).toBe("#123456");
    expect(shortValue("spacing", "13px")).toBe("13px");
    expect(checkLabel("spacing", "padding", "13px")).toBe("padding: 13px");
    const view = designCheck(ELEMENTS, TOKENS);
    expect(checkSummary(view)).toBe("4 off-system values on this screen. Point at one to preview its token on the page.");
    expect(checkSummary({ open: [], intentional: [] })).toBe("Everything on this screen uses your tokens.");
    expect(checkSummary({ open: [], intentional: view.open.slice(0, 1) })).toBe("Everything on this screen uses your tokens, apart from 1 value marked as intentional.");
  });
});
