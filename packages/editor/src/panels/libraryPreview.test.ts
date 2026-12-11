import { describe, expect, it } from "vitest";
import type { LibComponent } from "./commands.js";
import { previewProps } from "./LibraryPanel.js";

const comp = (props: LibComponent["props"]): LibComponent => ({ name: "C", file: "src/C.tsx", line: 1, folder: "src", shared: false, props, uses: 0 });

describe("#1256 a Library card's preview never throws on a missing prop", () => {
  it("a required list prop (InvoiceTable's invoices) says Needs data: the harness can't be handed a list", () => {
    for (const type of ["Invoice[]", "readonly Invoice[]", "Array<Invoice>"]) {
      expect(previewProps(comp([{ name: "invoices", type, optional: false }]))).toEqual({ props: {}, needsData: true });
    }
    expect(previewProps(comp([{ name: "invoices", type: "Invoice[]", optional: true }])).needsData).toBe(false);
  });
  it("keeps the insert's made-up values and leaves optional props, defaults, children and handlers alone", () => {
    const c = comp([
      { name: "tone", type: '"ok" | "warn"', optional: false, values: ["ok", "warn"] },
      { name: "count", type: "number", optional: false },
      { name: "rows", type: "Row[]", optional: true },
      { name: "children", type: "ReactNode", optional: false },
      { name: "onPick", type: "() => void", optional: false },
    ]);
    expect(previewProps(c)).toEqual({ props: { tone: "ok", count: 1 }, needsData: false });
  });
  it("a required prop it can't make up (an object) says Needs data instead of a preview", () => {
    expect(previewProps(comp([{ name: "invoice", type: "Invoice", optional: false }])).needsData).toBe(true);
  });
});
