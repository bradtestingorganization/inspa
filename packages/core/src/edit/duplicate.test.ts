import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { editJsxStructure, rewriteJsxDelete, rewriteJsxDuplicate, StructureEditError, structureStepPrompt } from "./duplicate.js";

/** 1-based line/column of the first occurrence of `needle` (after `from`, if given). */
function at(code: string, needle: string, from = 0): { line: number; column: number } {
  const i = code.indexOf(needle, from);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i);
  return { line: before.split("\n").length, column: i - (before.lastIndexOf("\n") + 1) + 1 };
}

function reason(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof StructureEditError) return e.reason;
    throw e;
  }
  return undefined;
}

const PAGE = `export function Page() {
  return (
    <div className="toolbar">
      <Button variant="secondary">Export</Button>
      <Card title="Total">
        <strong>$1,200</strong>
      </Card>
      <hr />
      <span>a</span> <span>b</span> <span>c</span>
    </div>
  );
}
`;

describe("rewriteJsxDuplicate", () => {
  it("copies a plain element onto the next line, same indentation", () => {
    const out = rewriteJsxDuplicate(PAGE, "Page.tsx", [at(PAGE, "<Button")]);
    expect(out.code).toBe(
      PAGE.replace(
        `      <Button variant="secondary">Export</Button>\n`,
        `      <Button variant="secondary">Export</Button>\n      <Button variant="secondary">Export</Button>\n`,
      ),
    );
    expect(out.copies).toEqual([{ line: 5, column: 7 }]);
    expect(out.tags).toEqual(["Button"]);
    expect(out.code.split("\n")[4]!.slice(6)).toMatch(/^<Button variant/);
  });

  it("copies an element with children as a whole block", () => {
    const out = rewriteJsxDuplicate(PAGE, "Page.tsx", [at(PAGE, "<Card")]);
    const card = `      <Card title="Total">\n        <strong>$1,200</strong>\n      </Card>\n`;
    expect(out.code).toBe(PAGE.replace(card, card + card));
    expect(out.copies).toEqual([{ line: 8, column: 7 }]);
  });

  it("copies a self-closing element", () => {
    const out = rewriteJsxDuplicate(PAGE, "Page.tsx", [at(PAGE, "<hr")]);
    expect(out.code).toBe(PAGE.replace(`      <hr />\n`, `      <hr />\n      <hr />\n`));
    expect(out.tags).toEqual(["hr"]);
  });

  it("copies an element inside a fragment", () => {
    const code = `const x = (\n  <>\n    <Logo />\n    <Nav />\n  </>\n);\n`;
    const out = rewriteJsxDuplicate(code, "x.tsx", [at(code, "<Nav")]);
    expect(out.code).toBe(`const x = (\n  <>\n    <Logo />\n    <Nav />\n    <Nav />\n  </>\n);\n`);
    expect(out.copies).toEqual([{ line: 5, column: 5 }]);
  });

  it("copies an element that shares its line, with its separator", () => {
    const out = rewriteJsxDuplicate(PAGE, "Page.tsx", [at(PAGE, "<span>b")]);
    expect(out.code).toBe(PAGE.replace(`<span>a</span> <span>b</span> <span>c</span>`, `<span>a</span> <span>b</span> <span>b</span> <span>c</span>`));
    expect(out.copies).toEqual([{ line: 9, column: 37 }]);
  });

  it("copies a literal child of a list item (each row gets the copy)", () => {
    const code = `function Rows({ rows }) {\n  return (\n    <ul>\n      {rows.map((r) => (\n        <li key={r.id}>\n          <button>Open</button>\n        </li>\n      ))}\n    </ul>\n  );\n}\n`;
    const out = rewriteJsxDuplicate(code, "Rows.jsx", [at(code, "<button")]);
    expect(out.code).toBe(code.replace(`          <button>Open</button>\n`, `          <button>Open</button>\n          <button>Open</button>\n`));
  });

  it("duplicates a multi-selection of siblings in one rewrite, each copy after its original", () => {
    const out = rewriteJsxDuplicate(PAGE, "Page.tsx", [at(PAGE, "<hr"), at(PAGE, "<Button")]);
    expect(out.tags).toEqual(["Button", "hr"]);
    expect(out.code).toBe(
      PAGE.replace(`      <Button variant="secondary">Export</Button>\n`, `      <Button variant="secondary">Export</Button>\n      <Button variant="secondary">Export</Button>\n`).replace(
        `      <hr />\n`,
        `      <hr />\n      <hr />\n`,
      ),
    );
    // The copies' positions in the new text.
    expect(out.copies).toEqual([
      { line: 5, column: 7 },
      { line: 10, column: 7 },
    ]);
    const lines = out.code.split("\n");
    expect(lines[9]!.trim()).toBe("<hr />");
  });

  it("keeps CRLF line endings", () => {
    const code = PAGE.replace(/\n/g, "\r\n");
    const out = rewriteJsxDuplicate(code, "Page.tsx", [at(code, "<hr")]);
    expect(out.code).toBe(code.replace(`      <hr />\r\n`, `      <hr />\r\n      <hr />\r\n`));
  });
});

describe("rewriteJsxDelete", () => {
  it("removes a plain element's line", () => {
    const out = rewriteJsxDelete(PAGE, "Page.tsx", [at(PAGE, "<Button")]);
    expect(out.code).toBe(PAGE.replace(`      <Button variant="secondary">Export</Button>\n`, ""));
    expect(out.tags).toEqual(["Button"]);
  });

  it("removes an element with children, every line of it", () => {
    const out = rewriteJsxDelete(PAGE, "Page.tsx", [at(PAGE, "<Card")]);
    expect(out.code).toBe(PAGE.replace(`      <Card title="Total">\n        <strong>$1,200</strong>\n      </Card>\n`, ""));
  });

  it("removes a self-closing element inside a fragment", () => {
    const code = `const x = (\n  <>\n    <Logo />\n    <Nav />\n  </>\n);\n`;
    expect(rewriteJsxDelete(code, "x.tsx", [at(code, "<Logo")]).code).toBe(`const x = (\n  <>\n    <Nav />\n  </>\n);\n`);
  });

  it("removes inline siblings with their separators", () => {
    const line = `<span>a</span> <span>b</span> <span>c</span>`;
    expect(rewriteJsxDelete(PAGE, "Page.tsx", [at(PAGE, "<span>a")]).code).toBe(PAGE.replace(line, `<span>b</span> <span>c</span>`));
    expect(rewriteJsxDelete(PAGE, "Page.tsx", [at(PAGE, "<span>c")]).code).toBe(PAGE.replace(line, `<span>a</span> <span>b</span>`));
    expect(rewriteJsxDelete(PAGE, "Page.tsx", [at(PAGE, "<span>b"), at(PAGE, "<span>c")]).code).toBe(PAGE.replace(line, `<span>a</span>`));
  });

  it("deletes a multi-selection in one rewrite", () => {
    const out = rewriteJsxDelete(PAGE, "Page.tsx", [at(PAGE, "<Button"), at(PAGE, "<hr")]);
    expect(out.code).toBe(PAGE.replace(`      <Button variant="secondary">Export</Button>\n`, "").replace(`      <hr />\n`, ""));
    expect(out.tags).toEqual(["Button", "hr"]);
  });

  it("delete after duplicate restores the file byte-for-byte", () => {
    const dup = rewriteJsxDuplicate(PAGE, "Page.tsx", [at(PAGE, "<Card")]);
    expect(rewriteJsxDelete(dup.code, "Page.tsx", dup.copies).code).toBe(PAGE);
    const inline = rewriteJsxDuplicate(PAGE, "Page.tsx", [at(PAGE, "<span>c")]);
    expect(rewriteJsxDelete(inline.code, "Page.tsx", inline.copies).code).toBe(PAGE);
  });
});

describe("refusals", () => {
  it("refuses the root a component returns", () => {
    const code = `export function Badge() {\n  return <span className="badge">New</span>;\n}\nexport const Pill = () => (\n  <em>pill</em>\n);\n`;
    expect(reason(() => rewriteJsxDuplicate(code, "Badge.tsx", [at(code, "<span")]))).toBe("root");
    expect(reason(() => rewriteJsxDelete(code, "Badge.tsx", [at(code, "<em")]))).toBe("root");
    expect(reason(() => rewriteJsxDelete(PAGE, "Page.tsx", [at(PAGE, "<div")]))).toBe("root");
  });

  it("refuses the item a .map returns", () => {
    const code = `function Rows({ rows }) {\n  return <ul>{rows.map((r) => <li key={r.id}>{r.name}</li>)}</ul>;\n}\n`;
    expect(reason(() => rewriteJsxDuplicate(code, "Rows.tsx", [at(code, "<li")]))).toBe("list");
    expect(reason(() => rewriteJsxDelete(code, "Rows.tsx", [at(code, "<li")]))).toBe("list");
  });

  it("refuses an element in a condition or a prop", () => {
    const code = `function A({ on }) {\n  return (\n    <div>\n      {on && <b>yes</b>}\n      <Header actions={<Button />} />\n    </div>\n  );\n}\n`;
    expect(reason(() => rewriteJsxDuplicate(code, "A.tsx", [at(code, "<b>")]))).toBe("expression");
    expect(reason(() => rewriteJsxDelete(code, "A.tsx", [at(code, "<Button")]))).toBe("expression");
  });

  it("refuses an unresolvable location, nested selections and nothing selected", () => {
    expect(reason(() => rewriteJsxDuplicate(PAGE, "Page.tsx", [{ line: 4, column: 3 }]))).toBe("not-found");
    expect(reason(() => rewriteJsxDelete(PAGE, "Page.tsx", [at(PAGE, "<Card"), at(PAGE, "<strong")]))).toBe("nested");
    expect(reason(() => rewriteJsxDelete(PAGE, "Page.tsx", []))).toBe("empty");
  });

  it("refuses the whole multi-selection when one element can't be done", () => {
    const code = `function A({ on }) {\n  return (\n    <div>\n      <i />\n      {on && <b>yes</b>}\n    </div>\n  );\n}\n`;
    expect(reason(() => rewriteJsxDelete(code, "A.tsx", [at(code, "<i"), at(code, "<b>")]))).toBe("expression");
  });
});

describe("editJsxStructure", () => {
  let root: string | undefined;
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  it("duplicates then deletes on disk; the file returns to its original bytes", async () => {
    root = await mkdtemp(join(tmpdir(), "inspa-dup-"));
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/Page.tsx"), PAGE);
    const loc = at(PAGE, "<Button");
    const dup = await editJsxStructure(root, { op: "duplicate", srcs: [`src/Page.tsx:${loc.line}:${loc.column}`] });
    expect(dup).toMatchObject({ op: "duplicate", files: ["src/Page.tsx"], srcs: ["src/Page.tsx:5:7"], elements: [{ tag: "Button", src: "src/Page.tsx:4:7" }] });
    expect(dup.diffs[0]).toMatchObject({ file: "src/Page.tsx", added: 1, removed: 0 });
    const del = await editJsxStructure(root, { op: "delete", srcs: dup.srcs });
    expect(del).toMatchObject({ op: "delete", files: ["src/Page.tsx"], srcs: [] });
    expect(await readFile(join(root, "src/Page.tsx"), "utf8")).toBe(PAGE);
  });

  it("writes nothing when an element is refused, and refuses an unknown file", async () => {
    root = await mkdtemp(join(tmpdir(), "inspa-dup-"));
    await writeFile(join(root, "Page.tsx"), PAGE);
    const div = at(PAGE, "<div");
    await expect(editJsxStructure(root, { op: "delete", srcs: [`Page.tsx:${div.line}:${div.column}`] })).rejects.toMatchObject({ reason: "root" });
    expect(await readFile(join(root, "Page.tsx"), "utf8")).toBe(PAGE);
    await expect(editJsxStructure(root, { op: "delete", srcs: ["Nope.tsx:1:1"] })).rejects.toMatchObject({ reason: "not-found" });
    await expect(editJsxStructure(root, { op: "delete", srcs: ["not a location"] })).rejects.toMatchObject({ reason: "not-found" });
  });
});

describe("structureStepPrompt", () => {
  it("names every element", () => {
    expect(
      structureStepPrompt("delete", [
        { tag: "Button", src: "src/a/Row.tsx:31:9" },
        { tag: "Badge", src: "src/a/Row.tsx:32:9" },
      ]),
    ).toBe("Deleted <Button> (Row.tsx:31), <Badge> (Row.tsx:32)");
    expect(structureStepPrompt("duplicate", [{ tag: "hr", src: "x.tsx:1:1" }])).toBe("Duplicated <hr> (x.tsx:1)");
  });
});
