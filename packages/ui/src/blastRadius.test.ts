import { describe, expect, it } from "vitest";
import { blastLabel, blastTarget, usedOnTarget } from "./blastRadius.js";
import type { EditSelection } from "./protocol.js";

const PILL = "src/components/StatusPill.tsx";

const sel = (over: Partial<EditSelection>): EditSelection =>
  ({ src: `${PILL}:16:10`, tag: "span", component: "StatusPill", label: "", source: null, ...over }) as EditSelection;

describe("blastTarget", () => {
  it("Applies to: Component writes the component's file", () => {
    expect(blastTarget(sel({ usage: "src/billing/InvoiceTable.tsx:32:15", scope: "component" }))).toEqual({ file: PILL });
  });

  it("an instance edits its call site's line; a plain element its own line", () => {
    expect(blastTarget(sel({ src: "src/billing/InvoiceTable.tsx:32:15", scope: "instance", definition: `${PILL}:16:10` }))).toEqual({
      file: "src/billing/InvoiceTable.tsx",
      line: 32,
    });
    expect(blastTarget(sel({ src: "src/layout/PageHeader.tsx:13:9", component: "PageHeader", tag: "h1" }))).toEqual({
      file: "src/layout/PageHeader.tsx",
      line: 13,
    });
  });

  it("no selection, a multi-selection or an unreadable src: none", () => {
    expect(blastTarget(null)).toBeNull();
    expect(blastTarget({ ...sel({}), also: [{ src: "src/App.tsx:3:5" }] })).toBeNull();
    expect(blastTarget(sel({ src: "nowhere" }))).toBeNull();
  });
});

describe("Used on (#233 part 3; E09 IN-11)", () => {
  const TABLE = "src/billing/InvoiceTable.tsx";

  it("the component's file at either Applies to; a plain element's own file; none for a multi-selection", () => {
    expect(usedOnTarget(sel({ usage: `${TABLE}:32:15`, scope: "component" }))).toEqual({ file: PILL });
    expect(usedOnTarget(sel({ src: `${TABLE}:32:15`, usage: `${TABLE}:32:15`, scope: "instance", definition: `${PILL}:16:10` }))).toEqual({ file: PILL });
    expect(usedOnTarget(sel({ src: "src/layout/PageHeader.tsx:13:9" }))).toEqual({ file: "src/layout/PageHeader.tsx" });
    expect(usedOnTarget({ ...sel({}), also: [{ src: "src/App.tsx:3:5" }] })).toBeNull();
    expect(usedOnTarget(sel({ src: "nowhere" }))).toBeNull();
    expect(usedOnTarget(null)).toBeNull();
  });
});

describe("helpers", () => {
  it("labels the strip", () => {
    expect(blastLabel(3)).toBe("Changes 3 screens");
    expect(blastLabel(1)).toBe("Changes 1 screen");
  });
});
