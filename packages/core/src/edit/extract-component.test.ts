import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExtractComponentError, componentNameProblem, extractComponent, rewriteExtractComponent } from "./extract-component.js";

/** 1-based line/column of the first occurrence of `needle`. */
function at(code: string, needle: string): { line: number; column: number } {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i);
  return { line: before.split("\n").length, column: i - (before.lastIndexOf("\n") + 1) + 1 };
}

function refusal(fn: () => unknown): { reason: string; message: string } | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof ExtractComponentError) return { reason: e.reason, message: e.message };
    throw e;
  }
  return undefined;
}

const TABLE = `import { StatusPill } from "../components/StatusPill.js";
import { formatAmount, type Invoice } from "../data/invoices.js";
import "./InvoiceTable.css";

export interface InvoiceTableProps {
  invoices: Invoice[];
  title: string;
}

export function InvoiceTable({ invoices, title }: InvoiceTableProps) {
  return (
    <table className="invoice-table">
      <caption>
        <strong>{title}</strong>
      </caption>
      <tbody>
        {invoices.map((inv) => (
          <tr key={inv.id}>
            <td className="num">{formatAmount(inv.amountCents)}</td>
            <td>
              <StatusPill status={inv.status} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
`;

const FILE = "src/billing/InvoiceTable.tsx";

describe("rewriteExtractComponent", () => {
  it("extracts plain JSX with no free names, re-indented, and uses it in place", () => {
    const code = `export function Page() {
  return (
    <main>
      <header className="top">
        <h1>Invoices</h1>
      </header>
    </main>
  );
}
`;
    const out = rewriteExtractComponent(code, "src/Page.tsx", at(code, "<header"), "TopBar", { dir: "src/components" });
    expect(out.props).toEqual([]);
    expect(out.component.file).toBe("src/components/TopBar.tsx");
    expect(out.component.code).toBe(`export function TopBar() {
  return (
    <header className="top">
      <h1>Invoices</h1>
    </header>
  );
}
`);
    expect(out.code).toBe(`import { TopBar } from "./components/TopBar";

export function Page() {
  return (
    <main>
      <TopBar />
    </main>
  );
}
`);
    expect(out).toMatchObject({ line: 6, column: 7, tag: "header" });
  });

  it("turns a parent prop into a typed prop passed at the call site", () => {
    const out = rewriteExtractComponent(TABLE, FILE, at(TABLE, "<caption>"), "TableCaption", { dir: "src/components" });
    expect(out.props).toEqual(["title"]);
    expect(out.code).toContain(`      <TableCaption title={title} />\n`);
    expect(out.code).toContain(`import { TableCaption } from "../components/TableCaption.js";`);
    expect(out.component.code).toContain(`import type { InvoiceTableProps } from "../billing/InvoiceTable.js";`);
    expect(out.component.code).toContain(`export interface TableCaptionProps {\n  title: InvoiceTableProps["title"];\n}`);
    expect(out.component.code).toContain(`export function TableCaption({ title }: TableCaptionProps) {`);
    expect(out.component.code).toContain(`    <caption>\n      <strong>{title}</strong>\n    </caption>\n`);
  });

  it("passes a .map item, copies the imports it needs and drops them from the original", () => {
    const out = rewriteExtractComponent(TABLE, FILE, at(TABLE, "<td>"), "StatusCell", { dir: "src/components" });
    expect(out.props).toEqual(["inv"]);
    expect(out.code).toContain(`            <StatusCell inv={inv} />\n`);
    // StatusPill is only used in the cell now: its import moves.
    expect(out.code).not.toContain(`import { StatusPill }`);
    expect(out.code.startsWith(`import { formatAmount, type Invoice }`)).toBe(true);
    expect(out.code).toContain(`import { formatAmount, type Invoice } from "../data/invoices.js";`);
    expect(out.component.code).toContain(`import { StatusPill } from "./StatusPill.js";`);
    expect(out.component.code).toContain(`  inv: InvoiceTableProps["invoices"][number];`);
    expect(out.component.code).toContain(`      <StatusPill status={inv.status} />`);
    expect(out.code.split("\n")[out.line - 1]!.slice(out.column - 1)).toMatch(/^<StatusCell inv=\{inv\} \/>/);
  });

  it("keeps the element's key at the call site when it is the .map item itself", () => {
    const out = rewriteExtractComponent(TABLE, FILE, at(TABLE, "<tr key"), "InvoiceRow", { dir: "src/billing" });
    expect(out.code).toContain(`<InvoiceRow key={inv.id} inv={inv} />`);
    expect(out.component.code).toContain(`    <tr>\n`);
    expect(out.component.code).not.toContain("key=");
    expect(out.component.code).toContain(`import { StatusPill } from "../components/StatusPill.js";`);
    expect(out.component.code).toContain(`import { formatAmount } from "../data/invoices.js";`);
    expect(out.component.code).toContain(`import type { InvoiceTableProps } from "./InvoiceTable.js";`);
    // formatAmount and StatusPill aren't used in the table any more; the type import stays.
    expect(out.code).toContain(`import { type Invoice } from "../data/invoices.js";`);
    expect(out.code).not.toContain("StatusPill");
  });

  it("refuses a handler closing over useState, and an assignment to an outer variable", () => {
    const code = `import { useState } from "react";
export function Menu() {
  const [open, setOpen] = useState(false);
  let count = 0;
  return (
    <div>
      <button onClick={() => setOpen(!open)}>Toggle</button>
      <span onClick={() => count++}>{count}</span>
    </div>
  );
}
`;
    const r = refusal(() => rewriteExtractComponent(code, "src/Menu.tsx", at(code, "<button"), "Toggle"));
    expect(r?.reason).toBe("unsafe");
    expect(r?.message).toMatch(/setOpen.*useState/);
    expect(refusal(() => rewriteExtractComponent(code, "src/Menu.tsx", at(code, "<span"), "Counter"))?.reason).toBe("unsafe");
    // Reading hook state outside a closure is a plain prop.
    const ok = `import { useState } from "react";
export function Menu() {
  const [open] = useState(false);
  return <div><b>{open ? "yes" : "no"}</b></div>;
}
`;
    expect(rewriteExtractComponent(ok, "src/Menu.tsx", at(ok, "<b>"), "OpenLabel").props).toEqual(["open"]);
  });

  it("refuses a name that collides or isn't PascalCase", () => {
    expect(refusal(() => rewriteExtractComponent(TABLE, FILE, at(TABLE, "<td>"), "StatusPill", { taken: ["StatusPill"] }))?.reason).toBe("exists");
    expect(refusal(() => rewriteExtractComponent(TABLE, FILE, at(TABLE, "<td>"), "InvoiceTable"))?.reason).toBe("exists");
    expect(refusal(() => rewriteExtractComponent(TABLE, FILE, at(TABLE, "<td>"), "Invoice"))?.reason).toBe("exists");
    expect(refusal(() => rewriteExtractComponent(TABLE, FILE, at(TABLE, "<td>"), "statusCell"))?.reason).toBe("invalid-name");
    expect(componentNameProblem("Status Cell")).toMatch(/PascalCase/);
    expect(componentNameProblem("StatusCell")).toBeUndefined();
    expect(refusal(() => rewriteExtractComponent(TABLE, FILE, { line: 2, column: 1 }, "Nope"))?.reason).toBe("not-found");
  });

  it("writes plain JSX files without types", () => {
    const code = `export function List({ items }) {
  return <ul>{items.map((it) => <li key={it.id}>{it.label}</li>)}</ul>;
}
`;
    const out = rewriteExtractComponent(code, "src/List.jsx", at(code, "<li"), "ListItem");
    expect(out.component.file).toBe("src/ListItem.jsx");
    expect(out.component.code).toContain("export function ListItem({ it }) {");
    expect(out.code).toContain(`<ListItem key={it.id} it={it} />`);
  });
});

describe("extractComponent (on disk)", () => {
  let root: string | undefined;
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  it("writes the new file into src/components and rewrites the original; a collision changes nothing", async () => {
    root = await mkdtemp(join(tmpdir(), "inspa-extract-"));
    await mkdir(join(root, "src/components"), { recursive: true });
    await mkdir(join(root, "src/billing"), { recursive: true });
    await writeFile(join(root, "src/components/StatusPill.tsx"), `export function StatusPill({ status }: { status: string }) {\n  return <span>{status}</span>;\n}\n`);
    await writeFile(join(root, FILE), TABLE);
    const loc = at(TABLE, "<td>");
    const res = await extractComponent(root, { src: `${FILE}:${loc.line}:${loc.column}`, name: "StatusCell" });
    expect(res).toMatchObject({ file: FILE, componentFile: "src/components/StatusCell.tsx", props: ["inv"], tag: "td" });
    expect(res.diffs.map((d) => [d.file, d.status])).toEqual([[FILE, "modified"], ["src/components/StatusCell.tsx", "added"]]);
    expect(await readFile(join(root, "src/components/StatusCell.tsx"), "utf8")).toContain("export function StatusCell");
    expect(await readFile(join(root, FILE), "utf8")).toContain("<StatusCell inv={inv} />");

    const after = await readFile(join(root, FILE), "utf8");
    const again = at(after, "<td className");
    await expect(extractComponent(root, { src: `${FILE}:${again.line}:${again.column}`, name: "StatusPill" })).rejects.toMatchObject({ reason: "exists" });
    expect(await readFile(join(root, FILE), "utf8")).toBe(after);
    expect(existsSync(join(root, "src/components/StatusPill.tsx"))).toBe(true);
  });
});
