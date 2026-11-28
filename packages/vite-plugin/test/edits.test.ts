// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { findEdited, NEAREST_EDIT_WINDOW, sameFile } from "../src/overlay/edits.js";

function page() {
  document.body.innerHTML = `
    <table id="table" data-inspa-src="src/billing/InvoiceTable.tsx:42:5" data-inspa-component="InvoiceTable">
      <thead><tr><th id="th" data-inspa-src="src/billing/InvoiceTable.tsx:46:13" data-inspa-component="InvoiceTable">Customer</th></tr></thead>
      <tbody>
        <tr><td class="cell" data-inspa-src="src/billing/InvoiceTable.tsx:52:15" data-inspa-component="InvoiceTable">a</td></tr>
        <tr><td class="cell" data-inspa-src="src/billing/InvoiceTable.tsx:52:15" data-inspa-component="InvoiceTable">b</td></tr>
      </tbody>
    </table>
    <button id="pay" data-inspa-src="src/ui/Button.tsx:2:40" data-inspa-component="Button" data-inspa-usage="src/billing/InvoiceTable.tsx:57:9">Pay</button>
    <div data-inspa-overlay=""><div id="mine" data-inspa-src="src/billing/InvoiceTable.tsx:46:13"></div></div>`;
  return (id: string) => document.getElementById(id)!;
}

describe("edit marks (#272)", () => {
  it("sameFile matches a path relative to a parent folder", () => {
    expect(sameFile("src/A.tsx", "src/A.tsx")).toBe(true);
    expect(sameFile("examples/app/src/A.tsx", "src/A.tsx")).toBe(true);
    expect(sameFile("./src/A.tsx", "app\\src\\A.tsx")).toBe(true);
    expect(sameFile("src/A.tsx", "src/B.tsx")).toBe(false);
    expect(sameFile("xsrc/A.tsx", "src/A.tsx")).toBe(false);
  });

  it("finds elements stamped on a changed line, every instance of a mapped one, never the overlay's own", () => {
    const $ = page();
    const found = findEdited(document, [{ file: "src/billing/InvoiceTable.tsx", lines: [[46, 46], [52, 52]] }]);
    expect(found.map((f) => f.el.id || f.el.textContent)).toEqual(["th", "a", "b"]);
    expect(found[0]!.key).toBe("src/billing/InvoiceTable.tsx:46:13|");
    expect(found[1]!.key).toBe(found[2]!.key);
    expect(found.every((f) => !f.outside)).toBe(true);
    expect(found.map((f) => f.el)).not.toContain($("mine"));
  });

  it("matches a component by its call site, and flags files outside the selected component", () => {
    const $ = page();
    const found = findEdited(document, [{ file: "app/src/billing/InvoiceTable.tsx", lines: [[57, 57]], outside: true }]);
    expect(found.map((f) => f.el)).toEqual([$("pay")]);
    expect(found[0]!.outside).toBe(true);
    expect(found[0]!.key).toBe("src/ui/Button.tsx:2:40|src/billing/InvoiceTable.tsx:57:9");
  });

  it("falls back to the nearest element opened above a change (a multi-line opening tag)", () => {
    const $ = page();
    expect(findEdited(document, [{ file: "src/billing/InvoiceTable.tsx", lines: [[47, 48]] }]).map((f) => f.el)).toEqual([$("th")]);
    // Too far above: nothing.
    expect(findEdited(document, [{ file: "src/billing/InvoiceTable.tsx", lines: [[60 + NEAREST_EDIT_WINDOW, 61 + NEAREST_EDIT_WINDOW]] }])).toEqual([]);
    expect(findEdited(document, [{ file: "src/other/Page.tsx", lines: [[46, 46]] }])).toEqual([]);
    expect(findEdited(document, [])).toEqual([]);
  });
});
