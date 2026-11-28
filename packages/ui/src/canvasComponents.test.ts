import { describe, expect, it } from "vitest";
import { cellProps, cellUrl, detectRows, disablable, gridColumns, gridRows, gridSize, harnessNote, instancesOf, newNodeSize, nodeRows, rowChoices, screensWith } from "./canvasComponents.js";
import { componentNodeSize } from "./canvasModel.js";
import type { CatalogCallSite, CatalogComponent } from "./components.js";
import type { MarkBox } from "./protocol.js";

const button: CatalogComponent = {
  name: "Button",
  file: "src/components/Button.tsx",
  line: 8,
  folder: "src/components",
  shared: true,
  props: [
    { name: "variant", type: '"primary" | "secondary"', optional: true, values: ["primary", "secondary"], default: "primary" },
    { name: "loading", type: "boolean", optional: true },
    { name: "onClick", type: "() => void", optional: true },
  ],
  extends: ["ButtonHTMLAttributes<HTMLButtonElement>"],
  uses: 5,
};
const card: CatalogComponent = { name: "Card", file: "src/components/Card.tsx", line: 3, folder: "src/components", shared: true, props: [{ name: "title", type: "string", optional: false }], extends: [], uses: 2 };
const sites: CatalogCallSite[] = [];

describe("component node grid (#1377)", () => {
  it("columns: Default and Hover, and Disabled where it applies", () => {
    expect(gridColumns(button).map((c) => c.label)).toEqual(["Default", "Hover", "Disabled"]);
    expect(gridColumns(card).map((c) => c.label)).toEqual(["Default", "Hover"]);
    expect(disablable({ props: [{ name: "disabled", type: "boolean", optional: true }], extends: [] })).toBe(true);
    expect(disablable({ props: [], extends: ['ComponentProps<"input">'] })).toBe(true);
    expect(disablable({ props: [], extends: ["HTMLAttributes<HTMLDivElement>"] })).toBe(false);
  });

  it("detects one row per value of each union-typed variant prop, and offers booleans to choose from", () => {
    expect(detectRows(button, sites)).toEqual([{ prop: "variant", values: ["primary", "secondary"] }]);
    expect(detectRows(card, sites)).toEqual([]);
    expect(rowChoices(button, sites)).toEqual([
      { prop: "variant", values: ["primary", "secondary"] },
      { prop: "loading", values: ["true"] },
    ]);
    expect(gridRows(detectRows(button)).map((r) => r.label)).toEqual(["variant: primary", "variant: secondary"]);
    expect(gridRows([{ prop: "loading", values: ["true"] }])[0]!.label).toBe("loading");
    // No variant props: one Default row.
    expect(gridRows([])).toEqual([{ prop: null, value: null, label: "Default" }]);
  });

  it("nothing is inferred silently: detected rows are not confirmed until the designer saves them", () => {
    expect(nodeRows({}, button, sites)).toEqual({ rows: [{ prop: "variant", values: ["primary", "secondary"] }], confirmed: false });
    expect(nodeRows({ rows: [{ prop: "variant", values: ["secondary"] }] }, button, sites)).toEqual({ rows: [{ prop: "variant", values: ["secondary"] }], confirmed: true });
    expect(nodeRows({ rows: [] }, button, sites)).toEqual({ rows: [], confirmed: true });
  });

  it("each cell is the harness render of the real component with the row's variant and the column's state", () => {
    const [primary, secondary] = gridRows(detectRows(button));
    const [, hover, disabled] = gridColumns(button);
    expect(cellProps(button, sites, secondary!)).toEqual({ variant: "secondary" });
    expect(cellProps(button, sites, gridRows([{ prop: "loading", values: ["true"] }])[0]!)).toEqual({ variant: "primary", loading: true });
    expect(cellProps(card, sites, gridRows([])[0]!)).toEqual({ title: "Title" });
    const url = new URL(cellUrl("http://localhost:5173/app", button, sites, secondary!, hover!)!);
    expect(url.pathname).toBe("/__inspa/component");
    expect(Object.fromEntries(url.searchParams)).toEqual({ name: "Button", file: "src/components/Button.tsx", single: "1", props: '{"variant":"secondary"}', state: "hover" });
    expect(new URL(cellUrl("http://localhost:5173/", button, sites, primary!, disabled!)!).searchParams.get("state")).toBe("disabled");
    expect(cellUrl(null, button, sites, primary!, hover!)).toBeNull();
  });

  it("sizes the card for the grid", () => {
    expect(gridSize(detectRows(button), button)).toEqual(componentNodeSize(2, 3));
    expect(newNodeSize(card)).toEqual(componentNodeSize(1, 2));
  });

  it("finds the component's instances among a screen's stamped elements", () => {
    const box = (b: Partial<MarkBox>): MarkBox => ({ src: "src/components/Button.tsx:9:10", tag: "button", x: 0, y: 0, width: 80, height: 32, ...b });
    const boxes = [
      box({ component: "Button", usage: "src/billing/InvoicesPage.tsx:40:8" }),
      box({ component: "Button", usage: "src/billing/InvoicesPage.tsx:52:8", x: 100 }),
      // An element inside the component that is not an instance's root.
      box({ component: "Button", src: "src/components/Button.tsx:10:12" }),
      // Another component, and a Button from another file.
      box({ component: "Card", src: "src/components/Card.tsx:4:5", usage: "src/App.tsx:3:3" }),
      box({ component: "Button", src: "src/legacy/Button.tsx:2:3", usage: "src/App.tsx:9:3" }),
    ];
    expect(instancesOf(boxes, button).map((b) => b.usage)).toEqual(["src/billing/InvoicesPage.tsx:40:8", "src/billing/InvoicesPage.tsx:52:8"]);
    expect(screensWith({ s1: boxes, s2: [boxes[3]!], s3: [] }, button)).toBe(1);
    expect(screensWith({ s1: boxes, s2: [boxes[3]!] }, card)).toBe(2);
  });

  it("says a Next app has no component previews yet", () => {
    expect(harnessNote(false)).toMatch(/not in Next yet/);
    expect(harnessNote(true)).toBeNull();
    expect(harnessNote(undefined)).toBeNull();
  });
});
