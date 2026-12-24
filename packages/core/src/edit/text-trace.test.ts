import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { diskProject, editJsxText, inspectText, memoryProject, traceElementText, type TextProject } from "../index.js";

/** `file:line:col` of the first `needle` in `files[file]`. */
function loc(files: Record<string, string>, file: string, needle: string) {
  const code = files[file]!;
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle} in ${file}`);
  const before = code.slice(0, i).split("\n");
  return { file, line: before.length, column: before[before.length - 1]!.length + 1 };
}

function trace(files: Record<string, string>, file: string, needle: string, text: string, project: TextProject = memoryProject(files)) {
  const t = traceElementText(project, loc(files, file, needle), text);
  if (!t) throw new Error("no trace");
  const { hits: _hits, ...rest } = t as typeof t & { hits?: unknown };
  return rest;
}

const HEADER = `export function PageHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <header>
      <h1 className="t">{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </header>
  );
}
`;

describe("traceElementText (#337)", () => {
  it("JSX text needs no trace: the static path handles it", () => {
    const files = { "src/A.tsx": `export const A = () => <h1>Hi</h1>;\n` };
    expect(traceElementText(memoryProject(files), loc(files, "src/A.tsx", "<h1"), "Hi")).toBeUndefined();
  });

  it("a prop: follows {title} to the call site's string attribute", () => {
    const files = {
      "src/layout/PageHeader.tsx": HEADER,
      "src/Page.tsx": `import { PageHeader } from "./layout/PageHeader.js";\nexport const Page = () => (\n  <PageHeader\n    title="Invoices"\n    subtitle={sub}\n  />\n);\n`,
      "src/Other.tsx": `import { PageHeader } from "./layout/PageHeader";\nexport const O = () => <PageHeader title="Customers" />;\n`,
    };
    expect(trace(files, "src/layout/PageHeader.tsx", "<h1", "Invoices")).toEqual({
      found: true,
      source: { kind: "prop", file: "src/Page.tsx", line: 4, column: 11, at: "src/Page.tsx:4:11", text: "Invoices", via: "<PageHeader title>" },
    });
    expect(trace(files, "src/layout/PageHeader.tsx", "<h1", "Customers")).toMatchObject({ found: true, source: { file: "src/Other.tsx", line: 2 } });
  });

  it("a prop: ignores a same-named component from another module", () => {
    const files = {
      "src/layout/PageHeader.tsx": HEADER,
      "src/Page.tsx": `import { PageHeader } from "./elsewhere";\nexport const Page = () => <PageHeader title="Invoices" />;\n`,
    };
    expect(trace(files, "src/layout/PageHeader.tsx", "<h1", "Invoices")).toMatchObject({ found: false, reason: "untraced", expr: "title" });
  });

  it("a prop: through a tsconfig alias, a default import under another name, and `baseUrl`", () => {
    const files = {
      "tsconfig.json": `{ "compilerOptions": { "baseUrl": ".", /* the app's own */ "paths": { "@/*": ["./src/*"] } } }`,
      "src/PageHeader.tsx": HEADER.replace("export function", "export default function"),
      "app/bills/page.tsx": `import Header from "@/PageHeader";\nexport default () => <Header title="Bills" />;\n`,
      "app/users/page.tsx": `import Top from "src/PageHeader";\nexport default () => <Top title="People" />;\n`,
      "app/other/page.tsx": `import { PageHeader } from "@/elsewhere/PageHeader";\nexport default () => <PageHeader title="Bills" />;\n`,
    };
    expect(trace(files, "src/PageHeader.tsx", "<h1", "Bills")).toMatchObject({ found: true, source: { file: "app/bills/page.tsx", line: 2 } });
    expect(trace(files, "src/PageHeader.tsx", "<h1", "People")).toMatchObject({ found: true, source: { file: "app/users/page.tsx", line: 2 } });
  });

  it("a prop: of two uses that pass the same words, the one the page rendered", () => {
    const use = `import { PageHeader } from "./PageHeader";\nexport const P = () => <PageHeader title="All posts" />;\n`;
    const files = { "src/PageHeader.tsx": HEADER, "src/One.tsx": use, "src/Two.tsx": use };
    const at = loc(files, "src/PageHeader.tsx", "<h1");
    expect(traceElementText(memoryProject(files), at, "All posts")).toMatchObject({ found: false, reason: "ambiguous" });
    expect(traceElementText(memoryProject(files), at, "All posts", loc(files, "src/Two.tsx", "<PageHeader"))).toMatchObject({
      found: true,
      source: { file: "src/Two.tsx", line: 2 },
    });
  });

  it("a label map: MAP[key] in the same file, and through an import", () => {
    const pill = `import type { S } from "./data";\nexport const STATUS_LABEL: Record<S, string> = {\n  Paid: "Paid",\n  Overdue: "Overdue",\n} as const;\nexport const Pill = ({ status }: { status: S }) => <span>{STATUS_LABEL[status]}</span>;\n`;
    const files = { "src/Pill.tsx": pill };
    expect(trace(files, "src/Pill.tsx", "<span", "Overdue")).toEqual({
      found: true,
      source: { kind: "constant", file: "src/Pill.tsx", line: 4, column: 12, at: "src/Pill.tsx:4:12", text: "Overdue", via: "STATUS_LABEL" },
    });
    const split = {
      "src/labels.ts": `export const LABELS = { del: 'Delete', save: 'Save' };\n`,
      "src/index.ts": `export { LABELS as L } from "./labels";\n`,
      "src/B.tsx": `import { L } from "./index.js";\nexport const B = () => <button>{L.del}</button>;\n`,
    };
    expect(trace(split, "src/B.tsx", "<button", "Delete")).toMatchObject({ found: true, source: { kind: "constant", file: "src/labels.ts", line: 1 } });
  });

  it("a constant: a const string, through ?? and a conditional", () => {
    const files = {
      "src/C.tsx": `const EMPTY = "Nothing here";\nexport const C = ({ n }: { n: number }) => <p>{n ? undefined ?? "Some" : EMPTY}</p>;\n`,
    };
    expect(trace(files, "src/C.tsx", "<p", "Nothing here")).toMatchObject({ found: true, source: { kind: "constant", line: 1 } });
    expect(trace(files, "src/C.tsx", "<p", "Some")).toMatchObject({ found: true, source: { line: 2 } });
  });

  it("seed data: {inv.customer} → the `customer:` literal with exactly that value", () => {
    const files = {
      "src/data/invoices.ts": `export const invoices = [\n  { id: "1", customer: "Globex" },\n  { id: "2", customer: "Initech" },\n];\n`,
      "src/T.tsx": `import { invoices } from "./data/invoices";\nexport const T = () => <ul>{invoices.map((inv) => (\n  <li key={inv.id}>{inv.customer}</li>\n))}</ul>;\n`,
    };
    expect(trace(files, "src/T.tsx", "<li", "Initech")).toEqual({
      found: true,
      source: { kind: "data", file: "src/data/invoices.ts", line: 3, column: 24, at: "src/data/invoices.ts:3:24", text: "Initech", via: "customer" },
    });
  });

  it("several equally likely literals are ambiguous, not guessed", () => {
    const files = {
      "src/data/invoices.ts": `export const invoices = [\n  { status: "Overdue" },\n  { status: "Overdue" },\n];\n`,
      "src/T.tsx": `export const T = ({ rows }) => rows.map((r) => <i>{r.status}</i>);\n`,
    };
    const t = trace(files, "src/T.tsx", "<i>", "Overdue");
    expect(t).toMatchObject({ found: false, reason: "ambiguous", expr: "r.status" });
    expect(t.found === false && t.candidates.map((c) => c.line)).toEqual([2, 3]);
    expect(t.found === false && t.message).toContain("matches 2 places");
  });

  it("a resolved literal beats a property-name search", () => {
    const files = {
      "src/layout/PageHeader.tsx": HEADER,
      "src/nav.ts": `export const nav = [{ label: "Invoices" }];\n`,
      "src/App.tsx": `import { PageHeader } from "./layout/PageHeader";\nimport { nav } from "./nav";\nconst label = nav.find(() => true)?.label ?? "";\nexport const A = () => <PageHeader title={label} />;\nexport const B = () => <PageHeader title="Invoices" />;\n`,
    };
    expect(trace(files, "src/layout/PageHeader.tsx", "<h1", "Invoices")).toMatchObject({ found: true, source: { file: "src/App.tsx", line: 5 } });
  });

  it("never matches a literal that isn't the rendered string; computed text is untraced", () => {
    const files = {
      "src/data.ts": `export const rows = [{ customer: "Globex Corp" }];\n`,
      "src/T.tsx": `export const T = ({ r, n }) => <div><b>{r.customer}</b><i>{\`\${n} items\`}</i><u>{t("delete")}</u><s>Invoice {r.id}</s></div>;\n`,
    };
    expect(trace(files, "src/T.tsx", "<b>", "Globex")).toMatchObject({ found: false, reason: "untraced", candidates: [] });
    expect(trace(files, "src/T.tsx", "<b>", "Globex  Corp ")).toMatchObject({ found: true }); // whitespace-normalized
    expect(trace(files, "src/T.tsx", "<i>", "3 items")).toMatchObject({ found: false, reason: "untraced" });
    expect(trace(files, "src/T.tsx", "<u>", "Delete")).toMatchObject({ found: false, reason: "untraced", expr: 't("delete")' });
    expect(trace(files, "src/T.tsx", "<s>", "Invoice 7")).toMatchObject({ found: false, reason: "untraced", expr: "r.id" });
  });

  it("{children} without a usage stamp: the call site's text", () => {
    const files = {
      "src/Pill.tsx": `export function Pill({ children }) {\n  return <span className="p">{children}</span>;\n}\n`,
      "src/A.tsx": `import { Pill } from "./Pill";\nexport const A = () => <Pill>Delete</Pill>;\n`,
    };
    expect(trace(files, "src/Pill.tsx", "<span", "Delete")).toMatchObject({ found: true, source: { kind: "prop", file: "src/A.tsx", line: 2 } });
  });
});

describe("inspectText / editJsxText with the tracer (on disk)", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function project(files: Record<string, string>): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), "inspa-trace-"));
    for (const [f, body] of Object.entries(files)) {
      await mkdir(join(dir, f, ".."), { recursive: true });
      await writeFile(join(dir, f), body);
    }
    return dir;
  }

  const files = {
    "src/layout/PageHeader.tsx": HEADER,
    "src/Page.tsx": `import { PageHeader } from "./layout/PageHeader.js";\nexport const Page = () => <PageHeader title="Invoices" />;\n`,
    "src/Pill.tsx": `const LABEL = { overdue: 'Overdue' };\nexport const Pill = ({ s }) => <span>{LABEL[s]}</span>;\n`,
    "src/Page.test.tsx": `const x = { title: "Invoices" };\n`,
  };

  it("inspects a prop with where it lives, and refuses without the rendered text as before", async () => {
    const root = await project(files);
    const h1 = "src/layout/PageHeader.tsx:4:7";
    expect(await inspectText(root, h1, undefined, "Invoices")).toMatchObject({
      editable: true,
      text: "Invoices",
      kind: "prop",
      at: "src/Page.tsx:2:45",
      file: "src/Page.tsx",
      src: h1,
    });
    expect(await inspectText(root, h1)).toMatchObject({ editable: false, reason: "expression", expr: "title" });
    expect(await inspectText(root, h1, undefined, "Billing")).toMatchObject({ editable: false, reason: "untraced", agent: true });
    expect(diskProject(root).files()).not.toContain("src/Page.test.tsx");
  });

  it("rewrites a call-site prop and a map entry, keeping quote style", async () => {
    const root = await project(files);
    const r = await editJsxText(root, { src: "src/layout/PageHeader.tsx:4:7", text: "Bills", expect: "Invoices", at: "src/Page.tsx:2:45" });
    expect(r).toMatchObject({ file: "src/Page.tsx", oldText: "Invoices", text: "Bills" });
    expect(await readFile(join(root, "src/Page.tsx"), "utf8")).toContain(`<PageHeader title="Bills" />`);
    expect(await readFile(join(root, "src/layout/PageHeader.tsx"), "utf8")).toBe(HEADER);

    await editJsxText(root, { src: "src/Pill.tsx:2:32", text: `Late "now"`, expect: "Overdue" });
    expect(await readFile(join(root, "src/Pill.tsx"), "utf8")).toContain(`{ overdue: 'Late "now"' }`);
    await editJsxText(root, { src: "src/layout/PageHeader.tsx:4:7", text: `Say "hi"`, expect: "Bills" });
    expect(await readFile(join(root, "src/Page.tsx"), "utf8")).toContain(`<PageHeader title={"Say \\"hi\\""} />`);
  });

  it("refuses a moved literal (stale), no expectation, and untraced text, changing nothing", async () => {
    const root = await project(files);
    const h1 = "src/layout/PageHeader.tsx:4:7";
    await expect(editJsxText(root, { src: h1, text: "x", expect: "Invoices", at: "src/Page.tsx:9:9" })).rejects.toMatchObject({ reason: "stale" });
    await expect(editJsxText(root, { src: h1, text: "x" })).rejects.toMatchObject({ reason: "expression" });
    await expect(editJsxText(root, { src: h1, text: "x", expect: "Nope" })).rejects.toMatchObject({ reason: "untraced" });
    await expect(editJsxText(root, { src: h1, text: "Invoices", expect: "Invoices" })).rejects.toMatchObject({ reason: "unchanged" });
    expect(await readFile(join(root, "src/Page.tsx"), "utf8")).toBe(files["src/Page.tsx"]);
  });
});

describe("translated text: a locale file string (#1005)", () => {
  const APP = `import { t } from "./i18n";
export function App() {
  return (
    <main>
      <h1>{t("title")}</h1>
      <h2>{i18n.t("invoices.heading")}</h2>
      <p>{$t("invoices.empty")}</p>
      <span>{intl.formatMessage({ id: "common:save" })}</span>
      <em>{t(key)}</em>
    </main>
  );
}
`;
  const EN = `{
  "title": "Invoices",
  "invoices": {
    "heading": "All invoices",
    "empty": "Nothing here"
  }
}
`;
  const DE = `{\n  "title": "Rechnungen",\n  "invoices.heading": "Alle Rechnungen"\n}\n`;
  const base = { "src/App.tsx": APP, "src/locales/en.json": EN, "src/locales/de.json": DE };

  it("resolves a flat, nested or dotted key in the locale whose value is the rendered text", () => {
    expect(trace(base, "src/App.tsx", "<h1", "Invoices")).toMatchObject({
      found: true,
      source: { kind: "locale", file: "src/locales/en.json", line: 2, at: "src/locales/en.json:2:12", text: "Invoices", via: "title" },
    });
    expect(trace(base, "src/App.tsx", "<h2", "All invoices")).toMatchObject({
      found: true,
      source: { kind: "locale", file: "src/locales/en.json", line: 4, via: "invoices.heading" },
    });
    // The German locale keeps the same key flat: the rendered text picks the file.
    expect(trace(base, "src/App.tsx", "<h2", "Alle Rechnungen")).toMatchObject({
      found: true,
      source: { kind: "locale", file: "src/locales/de.json", line: 3 },
    });
    expect(trace(base, "src/App.tsx", "<p", "Nothing here")).toMatchObject({ found: true, source: { via: "invoices.empty" } });
  });

  it("an i18next ns:key looks in <lang>/<ns>.json under public/locales", () => {
    const files = { ...base, "public/locales/en/common.json": `{ "save": "Save" }\n`, "public/locales/en/other.json": `{ "save": "Save" }\n` };
    expect(trace(files, "src/App.tsx", "<span", "Save")).toMatchObject({
      found: true,
      source: { kind: "locale", file: "public/locales/en/common.json", via: "common:save" },
    });
  });

  it("follows children, or the component's own text, through the place it is used (excalidraw, #2027)", () => {
    const files = {
      "pkg/locales/en.json": `{ "menu": { "hint": "Export, languages" }, "own": "Tools" }\n`,
      "pkg/Hints.tsx": `const MenuHint = ({ children }) => {\n  return <div className="hint">{children || t("own")}</div>;\n};\nexport { MenuHint };\n`,
      "app/Welcome.tsx": `import { Hints } from "@x/pkg";\nexport const Welcome = () => (\n  <Hints.MenuHint>\n    {t("menu.hint")}\n  </Hints.MenuHint>\n);\n`,
    };
    const at = loc(files, "pkg/Hints.tsx", "<div");
    const used = loc(files, "app/Welcome.tsx", "<Hints.MenuHint");
    expect(traceElementText(memoryProject(files), at, "Export, languages", used)).toMatchObject({
      found: true,
      source: { kind: "locale", file: "pkg/locales/en.json", via: "menu.hint" },
    });
    expect(traceElementText(memoryProject(files), at, "Tools", used)).toMatchObject({ found: true, source: { via: "own" } });
  });

  it("stays untraced for a computed key, a value that isn't the rendered text, or no locale files", () => {
    expect(trace(base, "src/App.tsx", "<em", "Invoices")).toMatchObject({ found: false, reason: "untraced", expr: "t(key)" });
    expect(trace(base, "src/App.tsx", "<h1", "Bills")).toMatchObject({ found: false, reason: "untraced", expr: `t("title")` });
    expect(trace({ "src/App.tsx": APP }, "src/App.tsx", "<h1", "Invoices")).toMatchObject({ found: false, reason: "untraced" });
  });

  it("the same value in two locale files is ambiguous, so the agent handles it", () => {
    const files = { ...base, "src/locales/en-GB.json": `{ "title": "Invoices" }\n` };
    const t = trace(files, "src/App.tsx", "<h1", "Invoices");
    expect(t).toMatchObject({ found: false, reason: "ambiguous" });
    expect(t.found ? [] : t.candidates.map((c) => c.file).sort()).toEqual(["src/locales/en-GB.json", "src/locales/en.json"]);
  });

  it("locale JSON never feeds prop or data searches", () => {
    const project = memoryProject({ "src/data/seed.json": `{ "customer": "Acme" }`, ...base });
    expect(project.files()).toEqual(["src/App.tsx"]);
    expect(project.localeFiles?.()).toEqual(["src/locales/en.json", "src/locales/de.json"]);
  });

  describe("on disk", () => {
    let dir: string;
    afterEach(async () => {
      if (dir) await rm(dir, { recursive: true, force: true });
    });
    async function project(files: Record<string, string>): Promise<string> {
      dir = await mkdtemp(join(tmpdir(), "inspa-locale-"));
      for (const [f, body] of Object.entries(files)) {
        await mkdir(join(dir, f, ".."), { recursive: true });
        await writeFile(join(dir, f), body);
      }
      return dir;
    }

    it("finds locale files in the common layouts, not in node_modules", async () => {
      const root = await project({
        ...base,
        "public/locales/fr/common.json": "{}",
        "messages/en.json": "{}",
        "node_modules/x/locales/en.json": "{}",
        "src/config.json": "{}",
      });
      expect([...(diskProject(root).localeFiles?.() ?? [])].sort()).toEqual([
        "messages/en.json",
        "public/locales/fr/common.json",
        "src/locales/de.json",
        "src/locales/en.json",
      ]);
    });

    it("inspects as a locale string and edits only that JSON value", async () => {
      const root = await project(base);
      const h1 = "src/App.tsx:5:7";
      expect(await inspectText(root, h1, undefined, "Invoices")).toMatchObject({
        editable: true,
        kind: "locale",
        file: "src/locales/en.json",
        at: "src/locales/en.json:2:12",
        via: "title",
      });
      const r = await editJsxText(root, { src: h1, text: "Bills", expect: "Invoices", at: "src/locales/en.json:2:12" });
      expect(r).toMatchObject({ file: "src/locales/en.json", oldText: "Invoices", text: "Bills" });
      expect(r.diff.diff).toContain(`+  "title": "Bills",`);
      expect(await readFile(join(root, "src/locales/en.json"), "utf8")).toBe(EN.replace(`"Invoices"`, `"Bills"`));
      expect(await readFile(join(root, "src/locales/de.json"), "utf8")).toBe(DE);
      expect(await readFile(join(root, "src/App.tsx"), "utf8")).toBe(APP);
      // Quotes and backslashes stay valid JSON.
      await editJsxText(root, { src: "src/App.tsx:6:7", text: `All "open" \\ paid`, expect: "All invoices" });
      expect(JSON.parse(await readFile(join(root, "src/locales/en.json"), "utf8"))).toMatchObject({ invoices: { heading: `All "open" \\ paid` } });
    });

    it("refuses when the value no longer matches what the designer saw, changing nothing", async () => {
      const root = await project(base);
      await expect(editJsxText(root, { src: "src/App.tsx:5:7", text: "Bills", expect: "Receipts" })).rejects.toMatchObject({ reason: "untraced" });
      await expect(editJsxText(root, { src: "src/App.tsx:5:7", text: "Bills", expect: "Invoices", at: "src/locales/de.json:2:12" })).rejects.toMatchObject({
        reason: "stale",
      });
      expect(await readFile(join(root, "src/locales/en.json"), "utf8")).toBe(EN);
    });
  });
});
