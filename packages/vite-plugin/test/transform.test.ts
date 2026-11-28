import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stampJsx } from "../src/transform.js";

const fixture = readFileSync(fileURLToPath(new URL("./fixtures/InvoiceTable.tsx", import.meta.url)), "utf8");
const REL = "src/billing/InvoiceTable.tsx";

/** 1-based line and column of the first occurrence of `needle` in the original fixture. */
function locate(needle: string): string {
  const idx = fixture.indexOf(needle);
  if (idx < 0) throw new Error(`not in fixture: ${needle}`);
  const before = fixture.slice(0, idx).split("\n");
  return `${before.length}:${before[before.length - 1]!.length + 1}`;
}

function stamped() {
  const r = stampJsx(fixture, REL, "InvoiceTable");
  if (!r) throw new Error("expected a result");
  return r;
}

describe("stampJsx", () => {
  it("stamps host elements with file:line:column and enclosing component", () => {
    const { code } = stamped();
    expect(code).toContain(
      `<table data-inspa-src="${REL}:${locate("<table")}" data-inspa-component="InvoiceTable" className="invoices">`,
    );
    expect(code).toContain(`<tbody data-inspa-src="${REL}:${locate("<tbody")}" data-inspa-component="InvoiceTable">`);
  });

  it("attributes JSX in nested lower-case helpers to the enclosing component", () => {
    const { code } = stamped();
    expect(code).toContain(`<tr data-inspa-src="${REL}:${locate("<tr ")}" data-inspa-component="InvoiceTable" key=`);
    expect(code).toContain(`<td data-inspa-src="${REL}:${locate("<td>")}" data-inspa-component="InvoiceTable">`);
  });

  it("names arrow, memo and forwardRef components from their binding", () => {
    const { code } = stamped();
    expect(code).toMatch(/<span data-inspa-src="[^"]+" data-inspa-component="Badge">/);
    expect(code).toMatch(/<section data-inspa-src="[^"]+" data-inspa-component="CardInner" \/>/);
    expect(code).toMatch(/<input data-inspa-src="[^"]+" data-inspa-component="Field" ref=/);
  });

  it("uses the fallback for anonymous default exports and keeps explicit attributes", () => {
    const { code } = stamped();
    expect(code).toContain(`<div data-inspa-src="custom">kept</div>`);
    expect(code).toMatch(/<em data-inspa-src="[^"]+" data-inspa-component="helper" \/>/);
  });

  it("stamps composite usages with data-inspa-usage, never fragments", () => {
    const { code } = stamped();
    expect(code).toContain(`<Button data-inspa-usage="${REL}:${locate("<Button")}" onClick=`);
    expect(code).toContain("<>\n");
    const noComposites = stampJsx(fixture, REL, "X", { stampComposites: false })!;
    expect(noComposites.code).not.toContain("data-inspa-usage");
  });

  it("skips <Fragment> and <React.Fragment>", () => {
    const r = stampJsx(`const A = () => <React.Fragment><Fragment><b /></Fragment></React.Fragment>;`, "a.tsx", "a")!;
    expect(r.code).toContain("<React.Fragment><Fragment><b data-inspa-src");
  });

  it("inserts after TS type arguments", () => {
    const r = stampJsx(`const A = () => <Select<Item> value={1} />;`, "a.tsx", "a")!;
    expect(r.code).toContain(`<Select<Item> data-inspa-usage="a.tsx:1:17" value={1} />`);
  });

  it("parses plain .jsx without TypeScript", () => {
    const r = stampJsx(`export function App() { return <p>hi</p>; }`, "src/App.jsx", "App")!;
    expect(r.code).toContain(`<p data-inspa-src="src/App.jsx:1:32" data-inspa-component="App">`);
  });

  it("returns null for files without JSX and for unparsable files", () => {
    expect(stampJsx("export const x = 1;", "a.ts", "a")).toBeNull();
    expect(stampJsx("const a = 1 < 2;", "a.ts", "a")).toBeNull();
    expect(stampJsx("<<<>>> ??? {", "a.tsx", "a")).toBeNull();
  });

  it("produces a sourcemap that maps stamped code back to the original lines", async () => {
    const { code, map } = stamped();
    const { TraceMap, originalPositionFor } = await import("@jridgewell/trace-mapping");
    const tracer = new TraceMap(map as never);
    const genLines = code.split("\n");
    const genLine = genLines.findIndex((l) => l.includes("<tbody")) + 1;
    const col = genLines[genLine - 1]!.indexOf("{rows.map");
    const pos = originalPositionFor(tracer, { line: genLine, column: col });
    const [line, column] = locate("{rows.map").split(":").map(Number);
    expect(pos.line).toBe(line);
    expect(pos.column).toBe(column! - 1);
    expect(map.sources).toEqual([REL]);
  });
});
