import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  importSpecifier,
  InsertEditError,
  insertJsxElement,
  insertNeedsAgent,
  isDefaultExport,
  jsxFor,
  parseInsertProps,
  rewriteJsxInsert,
  type InsertImport,
  type InsertWhere,
} from "../index.js";

function at(code: string, needle: string): { line: number; column: number } {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i).split("\n");
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

const BTN = "<Button>Go</Button>";
const IMP: InsertImport = { name: "Button", from: "./components/Button.js" };

function insert(code: string, needle: string, where: InsertWhere, imp?: InsertImport) {
  return rewriteJsxInsert(code, "src/App.tsx", at(code, needle), where, BTN, imp);
}

function refusal(code: string, needle: string, where: InsertWhere, imp?: InsertImport): InsertEditError {
  try {
    insert(code, needle, where, imp);
  } catch (e) {
    expect(e).toBeInstanceOf(InsertEditError);
    return e as InsertEditError;
  }
  throw new Error("expected a refusal");
}

/** The new element's reported start really is where `<Button>` now is. */
function startsAt(r: { code: string; line: number; column: number }) {
  const lines = r.code.split("\n");
  expect(lines[r.line - 1]!.slice(r.column - 1).startsWith("<Button")).toBe(true);
}

const PAGE = `import { Header } from "./Header.js";

export function Page() {
  return (
    <>
      <Header title="Invoices" />
      <main>
        <p>Hi</p>
      </main>
    </>
  );
}
`;

describe("jsxFor", () => {
  it("writes strings as attributes, numbers in braces, true bare, false in braces", () => {
    expect(jsxFor("Button", { variant: "primary", size: 2, disabled: true, wide: false }, "Button")).toBe(
      '<Button variant="primary" size={2} disabled wide={false}>Button</Button>',
    );
  });
  it("self-closes without children and braces text JSX can't hold", () => {
    expect(jsxFor("StatusPill", { status: "Paid" })).toBe('<StatusPill status="Paid" />');
    expect(jsxFor("Card", {}, "a {b} <c>")).toBe('<Card>{"a {b} <c>"}</Card>');
    expect(jsxFor("Card", { title: 'Say "hi"' })).toBe('<Card title={"Say \\"hi\\""} />');
  });
  it("refuses bad names", () => {
    expect(() => jsxFor("button")).toThrow(InsertEditError);
    expect(() => jsxFor("Button", { "bad name": "x" })).toThrow(InsertEditError);
    expect(() => jsxFor("Button", { children: "x" })).toThrow(InsertEditError);
  });
});

describe("rewriteJsxInsert", () => {
  it("after a child on its own line: a new line with the same indent, plus the import", () => {
    const r = insert(PAGE, "<Header", "after", IMP);
    expect(r.code).toBe(
      PAGE.replace('import { Header } from "./Header.js";', 'import { Header } from "./Header.js";\nimport { Button } from "./components/Button.js";').replace(
        '      <Header title="Invoices" />\n',
        `      <Header title="Invoices" />\n      ${BTN}\n`,
      ),
    );
    expect(r.imported).toBe(true);
    expect(r.targetTag).toBe("Header");
    expect(r.line).toBe(8);
    expect(r.column).toBe(7);
    startsAt(r);
  });

  it("before a child, without an import when the file already has it", () => {
    const code = PAGE.replace(
      'import { Header } from "./Header.js";',
      'import { Header } from "./Header.js";\nimport { Button } from "./components/Button.js";',
    );
    const r = insert(code, "<main>", "before", IMP);
    expect(r.imported).toBe(false);
    expect(r.code).toBe(code.replace("      <main>\n", `      ${BTN}\n      <main>\n`));
    startsAt(r);
  });

  it("inside an element whose children are on their own lines: the last child, same indent", () => {
    const r = insert(PAGE, "<main>", "inside");
    expect(r.code).toBe(PAGE.replace("        <p>Hi</p>\n", `        <p>Hi</p>\n        ${BTN}\n`));
    startsAt(r);
  });

  it("inside an inline element, and inside a self-closing host element", () => {
    const code = `export const A = () => <div><span>x</span></div>;\nexport const B = () => <section className="s" />;\n`;
    const r1 = insert(code, "<div>", "inside");
    expect(r1.code).toContain(`<div><span>x</span>${BTN}</div>`);
    startsAt(r1);
    const r2 = insert(code, "<section", "inside");
    expect(r2.code).toContain(`<section className="s">${BTN}</section>`);
    startsAt(r2);
  });

  it("siblings on one line: right next to the target", () => {
    const code = `export const A = () => <p><b>x</b> <i>y</i></p>;\n`;
    expect(insert(code, "<i>", "before").code).toContain(`<b>x</b> ${BTN}<i>y</i>`);
    const r = insert(code, "<b>", "after");
    expect(r.code).toContain(`<b>x</b>${BTN} <i>y</i>`);
    startsAt(r);
  });

  it("an expression position is wrapped in a fragment (ternary branch, return, prop)", () => {
    const code = `export const A = ({ on }: { on: boolean }) => (on ? <X /> : <Y title="t" />);\n`;
    const r = insert(code, "<Y", "after");
    expect(r.code).toContain(`on ? <X /> : <><Y title="t" />${BTN}</>`);
    startsAt(r);
    expect(insert(code, "<X", "before").code).toContain(`on ? <>${BTN}<X /></> : <Y`);

    const ret = `export function A() {\n  return (\n    <div>\n      x\n    </div>\n  );\n}\n`;
    const r2 = insert(ret, "<div>", "after");
    expect(r2.code).toBe(`export function A() {\n  return (\n    <>\n    <div>\n      x\n    </div>\n    ${BTN}\n    </>\n  );\n}\n`);
    startsAt(r2);
    const r3 = insert(ret, "<div>", "before");
    expect(r3.code).toBe(`export function A() {\n  return (\n    <>\n    ${BTN}\n    <div>\n      x\n    </div>\n    </>\n  );\n}\n`);
    startsAt(r3);
  });

  it("refuses list items, self-closing components (inside), void elements and name clashes", () => {
    const list = `export const L = ({ xs }: { xs: string[] }) => <ul>{xs.map((x) => <li key={x}>{x}</li>)}</ul>;\n`;
    expect(refusal(list, "<li", "after").reason).toBe("list");
    // Inside a list item is fine: it's the item's template.
    expect(insert(list, "<li", "inside").code).toContain(`<li key={x}>{x}${BTN}</li>`);
    expect(refusal(PAGE, "<Header", "inside").reason).toBe("inside");
    expect(refusal(`export const A = () => <form><input name="a" /></form>;\n`, "<input", "inside").reason).toBe("void");
    const clash = `import { Button } from "@acme/ui";\n${PAGE}`;
    expect(refusal(clash, "<Header", "after", IMP).reason).toBe("name-clash");
    const declared = `${PAGE}function Button() { return null; }\n`;
    expect(refusal(declared, "<Header", "after", IMP).reason).toBe("name-clash");
    expect(() => rewriteJsxInsert(PAGE, "src/App.tsx", { line: 2, column: 3 }, "after", BTN)).toThrow(/No JSX element/);
    expect(insertNeedsAgent("list")).toBe(true);
    expect(insertNeedsAgent("inside")).toBe(true);
    expect(insertNeedsAgent("not-found")).toBe(false);
  });

  it("an import from a barrel folder counts as having it", () => {
    const code = `import { Button } from "./components";\n${PAGE}`;
    expect(insert(code, "<Header", "after", IMP).imported).toBe(false);
  });

  it("follows the file's quotes and semicolons, and adds the first import after directives", () => {
    const code = `import { Header } from './Header'\n\nexport const A = () => (\n  <div>\n    <Header />\n  </div>\n)\n`;
    const r = insert(code, "<Header", "after", { name: "Button", from: "./components/Button" });
    expect(r.code.startsWith(`import { Header } from './Header'\nimport { Button } from './components/Button'\n`)).toBe(true);
    startsAt(r);
    const none = `"use client";\nexport const A = () => (\n  <div>\n    <p />\n  </div>\n);\n`;
    const r2 = insert(none, "<p", "after", { name: "Card", from: "./Card", default: true });
    expect(r2.code.startsWith(`"use client";\nimport Card from "./Card";\n`)).toBe(true);
  });
});

describe("importSpecifier / isDefaultExport", () => {
  it("follows the extension style of the file's relative imports", () => {
    expect(importSpecifier(`import { A } from "./a.js";`, "src/billing/Page.tsx", "src/components/Button.tsx")).toBe("../components/Button.js");
    expect(importSpecifier(`import { A } from "./a";\nimport "./x.css";`, "src/Page.tsx", "src/components/Button.tsx")).toBe("./components/Button");
    expect(importSpecifier(`import "./x.css";\nimport { A } from "./a.tsx";`, "src/Page.tsx", "src/components/Button.tsx")).toBe("./components/Button.tsx");
    expect(importSpecifier(``, "src/Page.tsx", "src/Button.tsx")).toBe("./Button");
  });
  it("tells default from named exports", () => {
    expect(isDefaultExport(`export function Button() {}`, "B.tsx", "Button")).toBe(false);
    expect(isDefaultExport(`export default function Button() {}`, "B.tsx", "Button")).toBe(true);
    expect(isDefaultExport(`function Button() {}\nexport default Button;`, "B.tsx", "Button")).toBe(true);
    expect(isDefaultExport(`export const Button = () => null;`, "B.tsx", "Button")).toBe(false);
  });
  it("parses props from JSON", () => {
    expect(parseInsertProps({ a: "x", b: 1, c: true })).toEqual({ a: "x", b: 1, c: true });
    expect(parseInsertProps(undefined)).toEqual({});
    expect(parseInsertProps({ a: { x: 1 } })).toBeNull();
    expect(parseInsertProps([1])).toBeNull();
  });
});

describe("insertJsxElement (on disk)", () => {
  it("uses the alias the page already imports the component by", async () => {
    const dir = await mkdtemp(join(tmpdir(), "inspa-insert-alias-"));
    await mkdir(join(dir, "src/ui"), { recursive: true });
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }));
    await writeFile(join(dir, "src/ui/button.tsx"), "export const Button = () => null;\n");
    await writeFile(join(dir, "src/Page.tsx"), 'import { Button } from "@/ui/button";\nexport const Page = () => <main><Button /></main>;\n');
    const r = await insertJsxElement(dir, { target: "src/Page.tsx:2:33", where: "after", component: { name: "Button", file: "src/ui/button.tsx" } });
    expect(r.imported).toBe(false);
    await rm(dir, { recursive: true, force: true });
  });

  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = "";
  });

  it("puts a library's whole example in, with what goes round it and its styles, once", async () => {
    root = await mkdtemp(join(tmpdir(), "inspa-insert-"));
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ dependencies: { react: "^19", "@mantine/core": "^8" } }));
    await writeFile(
      join(root, "src/Page.tsx"),
      'import { Text } from "@mantine/core";\nexport const Page = () => (\n  <main>\n    <Text>Hi</Text>\n  </main>\n);\n',
    );
    const put = (target: string, name: string) =>
      insertJsxElement(root, { target, where: "after", component: { name, file: "@mantine/core" }, part: `@mantine/core#${name}` });
    await put("src/Page.tsx:4:5", "Tabs");
    const code = await readFile(join(root, "src/Page.tsx"), "utf8");
    expect(code).toContain('import "@mantine/core/styles.css";');
    expect(code.match(/from "@mantine\/core"/g)).toHaveLength(1);
    expect(code).toMatch(/import \{ Text, [^}]*Tabs[^}]* \} from/);
    expect(code).toMatch(/\n {4}<MantineProvider>\n {6}<Tabs [^>]*>\n {8}<Tabs\.List>/);
    expect(code).toMatch(/\n {4}<\/MantineProvider>\n {2}<\/main>/);
    // The project draws the provider now, so the next part goes in without another.
    await put(`src/Page.tsx:${code.split("\n").findIndex((l) => l.includes("<Text>")) + 1}:5`, "Button");
    expect((await readFile(join(root, "src/Page.tsx"), "utf8")).match(/<MantineProvider>/g)).toHaveLength(1);
  });

  it("inserts the component and its import, and says where the new element starts", async () => {
    root = await mkdtemp(join(tmpdir(), "inspa-insert-"));
    await mkdir(join(root, "src", "components"), { recursive: true });
    await writeFile(join(root, "src", "components", "Button.tsx"), `export function Button() { return <button />; }\n`);
    await writeFile(join(root, "src", "Page.tsx"), PAGE);
    const r = await insertJsxElement(root, {
      target: "src/Page.tsx:6:7",
      where: "after",
      component: { name: "Button", file: "src/components/Button.tsx" },
      props: { variant: "primary" },
      children: "Button",
    });
    const code = await readFile(join(root, "src", "Page.tsx"), "utf8");
    expect(code).toContain('import { Button } from "./components/Button.js";');
    expect(code).toContain('      <Header title="Invoices" />\n      <Button variant="primary">Button</Button>\n');
    expect(r.src).toBe("src/Page.tsx:8:7");
    expect(r.imported).toBe(true);
    expect(r.jsx).toBe('<Button variant="primary">Button</Button>');
    expect(r.diff.added).toBe(2);
  });

  it("refuses a component file that isn't there", async () => {
    root = await mkdtemp(join(tmpdir(), "inspa-insert-"));
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "Page.tsx"), PAGE);
    await expect(insertJsxElement(root, { target: "src/Page.tsx:6:7", where: "after", component: { name: "Button", file: "src/Nope.tsx" } })).rejects.toThrow(
      InsertEditError,
    );
  });
});
