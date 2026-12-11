import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  decodeJsxEntities,
  editJsxText,
  escapeJsxText,
  inspectText,
  readJsxText,
  rewriteJsxText,
  TextEditError,
  warmTextParser,
} from "../index.js";

/** Line:column (1-based) of the first `needle` in `code`. */
function at(code: string, needle: string): [number, number] {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i).split("\n");
  return [before.length, before[before.length - 1]!.length + 1];
}

function rewrite(code: string, needle: string, text: string): string {
  const [l, c] = at(code, needle);
  return rewriteJsxText(code, "src/App.tsx", l, c, text);
}

function refusal(code: string, needle: string, text = "x"): TextEditError {
  try {
    rewrite(code, needle, text);
  } catch (e) {
    if (e instanceof TextEditError) return e;
    throw e;
  }
  throw new Error("expected a TextEditError");
}

describe("rewriteJsxText", () => {
  it("replaces plain JSX text and leaves everything else byte for byte", () => {
    const code = `export function App() {\n  return (\n    <main>\n      <h1 className="title">Invoices</h1>\n      <p>Other</p>\n    </main>\n  );\n}\n`;
    const out = rewrite(code, "<h1", "Billing history");
    expect(out).toBe(code.replace(">Invoices<", ">Billing history<"));
  });

  it("keeps the line breaks and indentation around multi-line text", () => {
    const code = `const A = () => (\n  <p>\n    Send a reminder\n    before the due date\n  </p>\n);\n`;
    const [l, c] = at(code, "<p>");
    expect(readJsxText(code, "a.tsx", l, c)).toMatchObject({ editable: true, text: "Send a reminder before the due date", line: 3 });
    const out = rewrite(code, "<p>", "Remind them early");
    expect(out).toBe(`const A = () => (\n  <p>\n    Remind them early\n  </p>\n);\n`);
  });

  it("keeps significant spaces next to the tags", () => {
    const code = `const A = () => <b> Due </b>;\n`;
    expect(rewrite(code, "<b>", "Overdue")).toBe(`const A = () => <b> Overdue </b>;\n`);
  });

  it("decodes entities when reading and escapes JSX specials when writing", () => {
    const code = `const A = () => <p>Terms &amp; conditions&nbsp;apply</p>;\n`;
    const [l, c] = at(code, "<p>");
    const info = readJsxText(code, "a.tsx", l, c);
    expect(info).toMatchObject({ editable: true, text: "Terms & conditions apply", form: "jsx-text" });
    expect(rewrite(code, "<p>", "Terms & privacy")).toBe(`const A = () => <p>Terms & privacy</p>;\n`);
    expect(rewrite(code, "<p>", "a < b {c} &amp; d")).toBe(
      `const A = () => <p>a &lt; b {"{"}c{"}"} &amp;amp; d</p>;\n`,
    );
  });

  it("round-trips through escape and decode", () => {
    const s = "Q&A <beta> {new} &copy; 2026 Inc";
    expect(decodeJsxEntities(escapeJsxText(s)).replace(/\{"([{}])"\}/g, "$1")).toBe(s);
  });

  it("rewrites a string literal in braces with its own quote style", () => {
    expect(rewrite(`const A = () => <span>{'Save'}</span>;`, "<span>", "Save draft")).toBe(
      `const A = () => <span>{'Save draft'}</span>;`,
    );
    expect(rewrite(`const A = () => <span>{"Save"}</span>;`, "<span>", `Say "hi"`)).toBe(
      `const A = () => <span>{"Say \\"hi\\""}</span>;`,
    );
  });

  it("ignores comments and whitespace-only lines between the tags", () => {
    const code = `const A = () => (\n  <h2>\n    {/* heading */}\n    Totals\n  </h2>\n);`;
    expect(rewrite(code, "<h2>", "Sums")).toContain("    Sums\n  </h2>");
  });

  it("refuses text that comes from an expression and names it", () => {
    const e = refusal(`const A = ({ invoice }) => <h1>Invoice {invoice.number}</h1>;`, "<h1>");
    expect(e.reason).toBe("expression");
    expect(e.expr).toBe("invoice.number");
    expect(e.message).toBe("This text comes from code ({invoice.number}); use the prompt.");
    expect(refusal(`const A = ({ children }) => <button>{children}</button>;`, "<button>").expr).toBe("children");
    expect(refusal("const A = () => <p>{`Hi ${name}`}</p>;", "<p>").reason).toBe("expression");
  });

  it("refuses nested elements, empty elements, split text, and empty or unchanged input", () => {
    expect(refusal(`const A = () => <p>Hi <b>there</b></p>;`, "<p>").reason).toBe("mixed");
    expect(refusal(`const A = () => <p>Hi{" "}there</p>;`, "<p>").reason).toBe("mixed");
    expect(refusal(`const A = () => <img alt="x" />;`, "<img").reason).toBe("empty");
    expect(refusal(`const A = () => <p></p>;`, "<p>").reason).toBe("empty");
    expect(refusal(`const A = () => <p>Hi</p>;`, "<p>", "   ").reason).toBe("empty");
    expect(refusal(`const A = () => <p>Hi</p>;`, "<p>", " Hi ").reason).toBe("unchanged");
  });

  it("refuses when no element starts at the location", () => {
    expect(() => rewriteJsxText(`const A = () => <p>Hi</p>;`, "a.tsx", 1, 3, "x")).toThrow(/No JSX element starts at/);
  });

  it("folds newlines in the new text into spaces", () => {
    expect(rewrite(`const A = () => <p>Hi</p>;`, "<p>", "Hello\nworld")).toBe(`const A = () => <p>Hello world</p>;`);
  });
});

describe("editJsxText (on disk)", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function project(files: Record<string, string>): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), "inspa-text-"));
    for (const [f, body] of Object.entries(files)) {
      await mkdir(join(dir, f, ".."), { recursive: true });
      await writeFile(join(dir, f), body);
    }
    return dir;
  }

  it("writes the file and reports the change", async () => {
    const root = await project({ "src/App.tsx": `export const App = () => <h1>Invoices</h1>;\n` });
    const r = await editJsxText(root, { src: "src/App.tsx:1:26", text: "Bills", expect: "Invoices" });
    expect(r).toMatchObject({ file: "src/App.tsx", src: "src/App.tsx:1:26" });
    expect(await readFile(join(root, "src/App.tsx"), "utf8")).toBe(`export const App = () => <h1>Bills</h1>;\n`);
  });

  it("follows a composite's {children} to its call site", async () => {
    const root = await project({
      "src/Button.tsx": `export const Button = ({ children }) => <button>{children}</button>;\n`,
      "src/App.tsx": `import { Button } from "./Button";\nexport const App = () => <Button>Save</Button>;\n`,
    });
    const info = await inspectText(root, "src/Button.tsx:1:41", "src/App.tsx:2:26");
    expect(info).toMatchObject({ editable: true, text: "Save", src: "src/App.tsx:2:26" });
    await editJsxText(root, { src: "src/Button.tsx:1:41", usage: "src/App.tsx:2:26", text: "Save invoice" });
    expect(await readFile(join(root, "src/App.tsx"), "utf8")).toContain("<Button>Save invoice</Button>");
    expect(await readFile(join(root, "src/Button.tsx"), "utf8")).toContain("{children}");
  });

  it("refuses a stale page and paths outside the root", async () => {
    const root = await project({ "src/App.tsx": `export const App = () => <h1>Invoices</h1>;\n` });
    await expect(editJsxText(root, { src: "src/App.tsx:1:26", text: "x", expect: "Payments" })).rejects.toMatchObject({ reason: "stale" });
    const outside = await inspectText(root, "../etc/passwd:1:1");
    expect(outside).toMatchObject({ editable: false, reason: "not-found" });
  });
});

describe("warmTextParser (#1285)", () => {
  it("parses its own snippets without throwing, and leaves later lookups unchanged", () => {
    expect(() => warmTextParser()).not.toThrow();
    const code = `export const A = () => <h1>Invoices</h1>;\n`;
    expect(readJsxText(code, "src/A.tsx", 1, 24)).toMatchObject({ editable: true, text: "Invoices", form: "jsx-text" });
  });
});
