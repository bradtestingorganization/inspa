import { describe, expect, it } from "vitest";
import { affectedScreens, blastLabel, blastTarget, parseSrcLocation, planTargets, rendersTarget, usedOn, usedOnTarget } from "./blastRadius.js";
import type { EditSelection } from "./protocol.js";

const PILL = "src/components/StatusPill.tsx";
const screens = [{ id: "s1" }, { id: "s2" }, { id: "s3" }, { id: "s4" }, { id: "s5" }];
/** Five screens: StatusPill renders on s1, s3 and s4. */
const srcs: Record<string, string[]> = {
  s1: ["src/App.tsx:40:5", `${PILL}:16:10`, "src/billing/InvoiceTable.tsx:32:15"],
  s2: ["src/App.tsx:40:5", "src/layout/PageHeader.tsx:12:5"],
  s3: ["src/App.tsx:40:5", `${PILL}:16:10`],
  s4: [`${PILL}:16:10`, "src/layout/PageHeader.tsx:12:5"],
  s5: ["src/App.tsx:40:5"],
};

const sel = (over: Partial<EditSelection>): EditSelection =>
  ({ src: `${PILL}:16:10`, tag: "span", component: "StatusPill", label: "", source: null, ...over }) as EditSelection;

describe("affectedScreens", () => {
  it("a component on 3 of 5 screens: those 3, in the canvas's order", () => {
    expect(affectedScreens(screens, srcs, { file: PILL }, "s1").map((s) => s.id)).toEqual(["s1", "s3", "s4"]);
    // From a screen that doesn't render it (or no screen focused): still those 3.
    expect(affectedScreens(screens, srcs, { file: PILL }, "s5").map((s) => s.id)).toEqual(["s1", "s3", "s4"]);
    expect(affectedScreens(screens, srcs, { file: PILL }, null).map((s) => s.id)).toEqual(["s1", "s3", "s4"]);
  });

  it("a component only on the current screen: empty", () => {
    expect(affectedScreens(screens, srcs, { file: "src/billing/InvoiceTable.tsx" }, "s1")).toEqual([]);
  });

  it("an unknown file, or no target: empty", () => {
    expect(affectedScreens(screens, srcs, { file: "src/Nope.tsx" }, "s1")).toEqual([]);
    expect(affectedScreens(screens, srcs, null, "s1")).toEqual([]);
  });

  it("a single line counts only the screens that render that line", () => {
    expect(affectedScreens(screens, srcs, { file: "src/App.tsx", line: 40 }, "s1").map((s) => s.id)).toEqual(["s1", "s2", "s3", "s5"]);
    expect(affectedScreens(screens, srcs, { file: "src/App.tsx", line: 41 }, "s1")).toEqual([]);
  });

  it("a screen that never reported its page is not counted", () => {
    expect(affectedScreens(screens, { s1: srcs.s1! }, { file: PILL }, "s1")).toEqual([]);
    // Only another screen renders it: that one is shown.
    expect(affectedScreens(screens, { s3: srcs.s3! }, { file: PILL }, "s1").map((s) => s.id)).toEqual(["s3"]);
  });
});

describe("a plan's files (Plan first, #233 part 2)", () => {
  const TABLE = "src/billing/InvoiceTable.tsx";

  it("a shared file plus a page-only one: the screens of either, once each, in the canvas's order", () => {
    expect(affectedScreens(screens, srcs, planTargets([TABLE, PILL]), "s1").map((s) => s.id)).toEqual(["s1", "s3", "s4"]);
    expect(affectedScreens(screens, srcs, planTargets([PILL, "src/layout/PageHeader.tsx"]), "s1").map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4"]);
  });

  it("only a page-only file, an unknown file or no files: empty", () => {
    expect(affectedScreens(screens, srcs, planTargets([TABLE]), "s1")).toEqual([]);
    expect(affectedScreens(screens, srcs, planTargets(["src/Nope.tsx"]), "s1")).toEqual([]);
    expect(affectedScreens(screens, srcs, planTargets([]), "s1")).toEqual([]);
    expect(affectedScreens(screens, srcs, [], "s1")).toEqual([]);
  });

  it("takes each file whole, as the overlay stamps it, once", () => {
    expect(planTargets([PILL, `./${PILL}`, `${PILL}:16:10`, " src\\layout\\PageHeader.tsx ", "", "  "])).toEqual([
      { file: PILL },
      { file: "src/layout/PageHeader.tsx" },
    ]);
    expect(planTargets(undefined)).toEqual([]);
  });
});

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
  const ids = (on: { screens: { id: string }[] }) => on.screens.map((s) => s.id);

  it("the component's file at either Applies to; a plain element's own file; none for a multi-selection", () => {
    expect(usedOnTarget(sel({ usage: `${TABLE}:32:15`, scope: "component" }))).toEqual({ file: PILL });
    expect(usedOnTarget(sel({ src: `${TABLE}:32:15`, usage: `${TABLE}:32:15`, scope: "instance", definition: `${PILL}:16:10` }))).toEqual({ file: PILL });
    expect(usedOnTarget(sel({ src: "src/layout/PageHeader.tsx:13:9" }))).toEqual({ file: "src/layout/PageHeader.tsx" });
    expect(usedOnTarget({ ...sel({}), also: [{ src: "src/App.tsx:3:5" }] })).toBeNull();
    expect(usedOnTarget(sel({ src: "nowhere" }))).toBeNull();
    expect(usedOnTarget(null)).toBeNull();
  });

  it("a component on 3 of 5 screens at Component scope: those 3, every one changed", () => {
    const on = usedOn(screens, srcs, { file: PILL }, { file: PILL }, "s1");
    expect(ids(on)).toEqual(["s1", "s3", "s4"]);
    expect(on.changes).toEqual(["s1", "s3", "s4"]);
  });

  it("the same component at This instance: still on those 3, the screen being edited and those rendering the call site change, listed first", () => {
    const on = usedOn(screens, srcs, { file: PILL }, { file: TABLE, line: 32 }, "s4");
    expect(ids(on)).toEqual(["s1", "s4", "s3"]);
    expect(on.changes).toEqual(["s1", "s4"]);
    // s1 renders the call site's line as a src too, s4 is being edited; s3 only renders the component.
    expect(usedOn(screens, srcs, { file: PILL }, { file: TABLE, line: 99 }, "s4").changes).toEqual(["s4"]);
  });

  it("the screen being edited counts even before its own frame reports its page", () => {
    const on = usedOn(screens, { s3: srcs.s3! }, { file: PILL }, { file: PILL }, "s1");
    expect(ids(on)).toEqual(["s1", "s3"]);
  });

  it("a component only on the current screen, an unknown file or no selection: empty", () => {
    expect(usedOn(screens, srcs, { file: TABLE }, { file: TABLE }, "s1")).toEqual({ screens: [], changes: [] });
    expect(usedOn(screens, srcs, { file: "src/Nope.tsx" }, null, "s1")).toEqual({ screens: [], changes: [] });
    expect(usedOn(screens, srcs, null, { file: PILL }, "s1")).toEqual({ screens: [], changes: [] });
  });
});

describe("helpers", () => {
  it("parses file:line[:col] and matches srcs", () => {
    expect(parseSrcLocation("src/a.tsx:3:5")).toEqual({ file: "src/a.tsx", line: 3 });
    expect(parseSrcLocation("C:/x/a.tsx:3")).toEqual({ file: "C:/x/a.tsx", line: 3 });
    expect(parseSrcLocation("a.tsx")).toBeNull();
    expect(rendersTarget(["src/a.tsx:3:5"], { file: "src/a.tsx" })).toBe(true);
    expect(rendersTarget(["src/a.tsx:3:5"], { file: "src/a.ts" })).toBe(false);
  });

  it("labels the strip", () => {
    expect(blastLabel(3)).toBe("Changes 3 screens");
    expect(blastLabel(1)).toBe("Changes 1 screen");
  });
});
