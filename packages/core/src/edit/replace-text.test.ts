import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  findTextMatches,
  memoryProject,
  planReplaceText,
  ReplaceTextError,
  replaceStepPrompt,
  replaceTextOnDisk,
  searchRegExp,
  type ReplaceTextRequest,
} from "../index.js";

function apply(files: Record<string, string>, req: ReplaceTextRequest): Record<string, string> {
  const out = { ...files };
  for (const f of planReplaceText(memoryProject(files), req).files) out[f.file] = f.after;
  return out;
}

const HEADER = `export function PageHeader({ title }: { title: string }) {
  return <h1 className="title">{title}</h1>;
}
`;

describe("findTextMatches (#402)", () => {
  it("JSX text: every occurrence, with file:line, context and the element to outline", () => {
    const files = { "src/A.tsx": `export const A = () => (\n  <div>\n    <h1>Invoices</h1>\n    <p>Invoice totals by invoice date</p>\n  </div>\n);\n` };
    const { matches, truncated } = findTextMatches(memoryProject(files), "invoice");
    expect(truncated).toBe(false);
    expect(matches.map((m) => [m.id, m.kind, m.before, m.match, m.after, m.src])).toEqual([
      ["src/A.tsx:3:9#0", "jsx-text", "", "Invoice", "s", "src/A.tsx:3:5"],
      ["src/A.tsx:4:8#0", "jsx-text", "", "Invoice", " totals by invoice date", "src/A.tsx:4:5"],
      ["src/A.tsx:4:8#1", "jsx-text", "Invoice totals by ", "invoice", " date", "src/A.tsx:4:5"],
    ]);
    expect(matches[0]).toMatchObject({ file: "src/A.tsx", line: 3, column: 9, text: "Invoices" });
  });

  it("a string prop that renders, on an element and on a component", () => {
    const files = {
      "src/layout/PageHeader.tsx": HEADER,
      "src/Page.tsx": `import { PageHeader } from "./layout/PageHeader";\nexport const P = () => (\n  <>\n    <PageHeader title="Invoices" />\n    <input placeholder="Search invoices" aria-label="Invoice search" name="invoice" />\n  </>\n);\n`,
    };
    const m = findTextMatches(memoryProject(files), "invoice").matches;
    expect(m.map((x) => [x.file, x.line, x.kind, x.text])).toEqual([
      ["src/Page.tsx", 4, "prop", "Invoices"],
      ["src/Page.tsx", 5, "prop", "Search invoices"],
      ["src/Page.tsx", 5, "prop", "Invoice search"],
    ]);
    expect(m[0]!.via).toBe("<PageHeader title>");
  });

  it("a constant used twice is one match (one literal), traced through an import", () => {
    const files = {
      "src/copy.ts": `export const NOUN = "Invoice";\n`,
      "src/A.tsx": `import { NOUN } from "./copy";\nexport const A = () => <h1>{NOUN}</h1>;\n`,
      "src/B.tsx": `import { NOUN } from "./copy";\nexport const B = () => <button title={NOUN}>{NOUN}</button>;\n`,
    };
    const m = findTextMatches(memoryProject(files), "Invoice").matches;
    expect(m.map((x) => [x.id, x.kind])).toEqual([["src/copy.ts:1:21#0", "constant"]]);
    expect(apply(files, { find: "Invoice", replace: "Bill" })["src/copy.ts"]).toBe(`export const NOUN = "Bill";\n`);
  });

  it("a label map: every entry the page can show", () => {
    const files = {
      "src/A.tsx": `const STATUS_LABEL = { draft: "Draft invoice", paid: "Paid invoice", sent: "Sent" };\nexport const A = ({ s }: { s: keyof typeof STATUS_LABEL }) => <span>{STATUS_LABEL[s]}</span>;\n`,
    };
    const m = findTextMatches(memoryProject(files), "invoice").matches;
    expect(m.map((x) => [x.text, x.via])).toEqual([
      ["Draft invoice", "STATUS_LABEL"],
      ["Paid invoice", "STATUS_LABEL"],
    ]);
    expect(apply(files, { find: "invoice", replace: "bill", matchCase: true })["src/A.tsx"]).toContain(`{ draft: "Draft bill", paid: "Paid bill", sent: "Sent" }`);
  });

  it("seed data the tracer reaches through a .map callback", () => {
    const files = {
      "src/data/invoices.ts": `export const INVOICES = [{ id: "1", customer: "Invoice Ltd", cls: "Invoice" }];\n`,
      "src/List.tsx": `import { INVOICES } from "./data/invoices";\nexport const L = () => <ul>{INVOICES.map((inv) => <li key={inv.id}>{inv.customer}</li>)}</ul>;\n`,
    };
    const m = findTextMatches(memoryProject(files), "Invoice").matches;
    expect(m.map((x) => [x.kind, x.text])).toEqual([["data", "Invoice Ltd"]]);
  });

  it("match case: a case-sensitive miss", () => {
    const files = { "src/A.tsx": `export const A = () => <h1>invoices</h1>;\n` };
    expect(findTextMatches(memoryProject(files), "Invoice", { matchCase: true }).matches).toEqual([]);
    expect(findTextMatches(memoryProject(files), "Invoice").matches).toHaveLength(1);
  });

  it("whole word: Invoice doesn't match inside Invoices", () => {
    const files = { "src/A.tsx": `export const A = () => <p>Invoice, Invoices, e-Invoice, Invoice_1</p>;\n` };
    const m = findTextMatches(memoryProject(files), "Invoice", { wholeWord: true }).matches;
    expect(m.map((x) => x.index)).toEqual([0, 21]);
    expect(apply(files, { find: "Invoice", replace: "Bill", wholeWord: true })["src/A.tsx"]).toBe(
      `export const A = () => <p>Bill, Invoices, e-Bill, Invoice_1</p>;\n`,
    );
  });

  it("identifiers, imports, class names, CSS and comments with the same name are left alone", () => {
    const files = {
      "src/Invoice.tsx": `// Invoice row\nimport "./Invoice.css";\nimport { Invoice as InvoiceType } from "./types/Invoice";\nconst Invoice = "x";\nexport function InvoiceRow({ invoice }: { invoice: InvoiceType }) {\n  /* Invoice */\n  return <div className="Invoice" id="Invoice" data-kind="Invoice">{invoice.total}{/* Invoice */}<Invoice /></div>;\n}\n`,
      "src/Invoice.css": `.Invoice { color: red; }\n`,
    };
    expect(findTextMatches(memoryProject(files), "Invoice").matches).toEqual([]);
    expect(() => planReplaceText(memoryProject(files), { find: "Invoice", replace: "Bill" })).toThrow(ReplaceTextError);
  });

  it("an empty search finds nothing", () => {
    expect(findTextMatches(memoryProject({ "src/A.tsx": `export const A = () => <p>x</p>;\n` }), "  ").matches).toEqual([]);
  });

  it("searchRegExp escapes the search", () => {
    expect("a.b axb".match(searchRegExp("a.b"))).toEqual(["a.b"]);
  });
});

describe("planReplaceText (#402)", () => {
  const FILES = {
    "src/A.tsx": `export const A = () => (\n  <section>\n    <h1>Invoices</h1>\n    <p>\n      Every invoice you sent.\n    </p>\n  </section>\n);\n`,
    "src/B.tsx": `export const B = () => <button title='Invoice actions' aria-label="New invoice">{"New invoice"}</button>;\n`,
  };

  it("replaces every match across files, keeping quotes, line breaks and indentation", () => {
    const plan = planReplaceText(memoryProject(FILES), { find: "invoice", replace: "bill" });
    expect(plan.count).toBe(5);
    expect(plan.files.map((f) => f.file)).toEqual(["src/A.tsx", "src/B.tsx"]);
    expect(plan.files[0]!.after).toBe(`export const A = () => (\n  <section>\n    <h1>bills</h1>\n    <p>\n      Every bill you sent.\n    </p>\n  </section>\n);\n`);
    expect(plan.files[1]!.after).toBe(`export const B = () => <button title='bill actions' aria-label="New bill">{"New bill"}</button>;\n`);
  });

  it("applies only the ticked matches", () => {
    const ids = findTextMatches(memoryProject(FILES), "invoice")
      .matches.filter((m) => m.file === "src/B.tsx" && m.text === "New invoice" && m.kind === "jsx-text")
      .map((m) => m.id);
    expect(ids).toHaveLength(1);
    const out = apply(FILES, { find: "invoice", replace: "bill", ids });
    expect(out["src/A.tsx"]).toBe(FILES["src/A.tsx"]);
    expect(out["src/B.tsx"]).toBe(`export const B = () => <button title='Invoice actions' aria-label="New invoice">{"New bill"}</button>;\n`);
  });

  it("escapes the replacement for JSX and keeps entities in the source", () => {
    const files = { "src/A.tsx": `export const A = () => <p>Invoice &amp; receipt</p>;\n` };
    expect(apply(files, { find: "Invoice", replace: "Bill <draft>" })["src/A.tsx"]).toBe(`export const A = () => <p>Bill &lt;draft&gt; &amp; receipt</p>;\n`);
  });

  it("is stale when a ticked id no longer matches, and refuses a no-op", () => {
    expect(() => planReplaceText(memoryProject(FILES), { find: "invoice", replace: "bill", ids: ["src/A.tsx:99:1#0"] })).toThrow(/search again/);
    expect(() => planReplaceText(memoryProject(FILES), { find: "x", replace: "x" })).toThrow(/same/);
    expect(() => planReplaceText(memoryProject(FILES), { find: "", replace: "x" })).toThrow(/find/);
  });

  it("names the step", () => {
    expect(replaceStepPrompt("Invoice", "Bill", 3, 2)).toBe(`Replace "Invoice" → "Bill" (3 in 2 files)`);
  });
});

describe("replaceTextOnDisk (#402)", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("writes every file and returns a diff for each", async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-replace-"));
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "src/A.tsx"), `export const A = () => <h1>Invoices</h1>;\n`);
    await writeFile(join(dir, "src/B.tsx"), `export const B = () => <p title="Invoice">x</p>;\n`);
    const r = await replaceTextOnDisk(dir, { find: "Invoice", replace: "Bill", matchCase: true });
    expect(r.files).toEqual(["src/A.tsx", "src/B.tsx"]);
    expect(r.count).toBe(2);
    expect(r.diffs.map((d) => d.file)).toEqual(["src/A.tsx", "src/B.tsx"]);
    expect(r.diffs[0]!.diff).toContain("+export const A = () => <h1>Bills</h1>;");
    expect(await readFile(join(dir, "src/A.tsx"), "utf8")).toBe(`export const A = () => <h1>Bills</h1>;\n`);
    expect(await readFile(join(dir, "src/B.tsx"), "utf8")).toBe(`export const B = () => <p title="Bill">x</p>;\n`);
  });
});
