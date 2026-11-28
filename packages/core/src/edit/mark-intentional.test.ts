import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { intentionalAt, markIntentional, MarkIntentionalError, markIntentionalOnDisk, markIntentionalStepPrompt } from "./mark-intentional.js";

const FILE = "src/Header.tsx";

const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof MarkIntentionalError ? e.reason : `threw ${String(e)}`;
  }
  return "no error";
};

describe("markIntentional (#1376)", () => {
  it("writes a JSX comment above an element that is a child of another element", () => {
    const code = ["export function Header() {", "  return (", "    <header>", "      <h1 style={{ padding: 13 }}>Invoices</h1>", "    </header>", "  );", "}", ""].join("\n");
    const out = markIntentional(code, FILE, { line: 4, column: 7 }, "spacing");
    expect(out).toMatchObject({ tag: "h1", line: 5, column: 7, how: "comment" });
    expect(out.code.split("\n").slice(3, 5)).toEqual(["      {/* inspa-ignore-next-line spacing */}", "      <h1 style={{ padding: 13 }}>Invoices</h1>"]);
  });

  it("writes a // comment above a root element, a mapped element and one after `return`", () => {
    const root = ["function A() {", "  return (", "    <h1 style={{ padding: 13 }}>Invoices</h1>", "  );", "}"].join("\n");
    expect(markIntentional(root, FILE, { line: 3, column: 5 }, "spacing").code.split("\n")[2]).toBe("    // inspa-ignore-next-line spacing");

    const sameLine = ["function A() {", "  return <h1 style={{ padding: 13 }}>Invoices</h1>;", "}"].join("\n");
    expect(markIntentional(sameLine, FILE, { line: 2, column: 10 }, "spacing").code.split("\n")[1]).toBe("  // inspa-ignore-next-line spacing");

    const mapped = ["const A = () => (", "  <ul>", "    {items.map((i) => (", "      <li style={{ color: '#123456' }}>{i}</li>", "    ))}", "  </ul>", ");"].join("\n");
    expect(markIntentional(mapped, FILE, { line: 4, column: 7 }, "color").code.split("\n")[3]).toBe("      // inspa-ignore-next-line color");
  });

  it("writes a JSX comment when the line starts among an element's children, whatever the element sits in", () => {
    const cond = ["const A = () => (", "  <div>", "    {open && <b style={{ fontSize: 13 }}>x</b>}", "  </div>", ");"].join("\n");
    expect(markIntentional(cond, FILE, { line: 3, column: 14 }, "font-size").code.split("\n")[2]).toBe("    {/* inspa-ignore-next-line font-size */}");
  });

  it("writes a block comment among a tag's attributes", () => {
    const code = ["const A = () => (", "  <Button", '    label="Pay"', "    icon={<Icon style={{ color: '#123456' }} />}", "  />", ");"].join("\n");
    const out = markIntentional(code, FILE, { line: 4, column: 11 }, "color");
    expect(out.code.split("\n")[3]).toBe("    /* inspa-ignore-next-line color */");
    expect(out).toMatchObject({ tag: "Icon", line: 5, column: 11 });
  });

  it("adds a second kind to the comment that is already above the element", () => {
    const code = ["const A = () => (", "  <header>", "    {/* inspa-ignore-next-line spacing */}", "    <h1 style={{ padding: 13, color: '#123456' }}>Invoices</h1>", "  </header>", ");"].join("\n");
    const out = markIntentional(code, FILE, { line: 4, column: 5 }, "color");
    expect(out).toMatchObject({ line: 4, column: 5, how: "kind" });
    expect(out.code.split("\n")[2]).toBe("    {/* inspa-ignore-next-line spacing color */}");
    expect(out.code.split("\n")).toHaveLength(code.split("\n").length);
  });

  it("keeps CRLF line endings and the rest of the file byte for byte", () => {
    const code = ["const A = () => (", "  <div>", "    <b style={{ padding: 13 }}>x</b>", "  </div>", ");", ""].join("\r\n");
    const out = markIntentional(code, FILE, { line: 3, column: 5 }, "spacing").code;
    expect(out).toBe(code.replace("    <b ", "    {/* inspa-ignore-next-line spacing */}\r\n    <b "));
  });

  it("refuses what is already marked, an unknown kind, a missing element and a line inside a template string", () => {
    const marked = ["const A = () => (", "  // inspa-ignore-next-line", "  <h1 style={{ padding: 13 }}>Invoices</h1>", ");"].join("\n");
    expect(reason(() => markIntentional(marked, FILE, { line: 3, column: 3 }, "spacing"))).toBe("unchanged");
    const plain = ["const A = () => (", "  <h1 style={{ padding: 13 }}>Invoices</h1>", ");"].join("\n");
    expect(reason(() => markIntentional(plain, FILE, { line: 2, column: 3 }, "contrast"))).toBe("invalid");
    expect(reason(() => markIntentional(plain, FILE, { line: 2, column: 9 }, "spacing"))).toBe("not-found");
    const inTemplate = ["const s = `", "  ${(<b style={{ padding: 13 }}>x</b>)} tail", "`;"].join("\n");
    expect(reason(() => markIntentional(inTemplate, FILE, { line: 2, column: 6 }, "spacing"))).toBe("cant-place");
  });

  it("names the step", () => {
    expect(markIntentionalStepPrompt({ tag: "h1", kind: "spacing" })).toBe("Marked the off-system spacing on <h1> as intentional");
    expect(markIntentionalStepPrompt({ tag: "Button", kind: "color" })).toBe("Marked the off-system colour on <Button> as intentional");
  });
});

describe("on disk", () => {
  let root = "";
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = "";
  });
  const setup = (code: string) => {
    root = mkdtempSync(join(tmpdir(), "inspa-intentional-"));
    writeFileSync(join(root, "Header.tsx"), code);
  };

  it("writes the comment, returns the element's new place and a diff, and intentionalAt reads it back", async () => {
    setup(["const A = () => (", "  <header>", "    <h1 style={{ padding: 13 }}>Invoices</h1>", "    <p style={{ padding: 13 }}>x</p>", "  </header>", ");", ""].join("\n"));
    expect(await intentionalAt(root, ["Header.tsx:3:5", "Header.tsx:4:5"])).toEqual({});
    const res = await markIntentionalOnDisk(root, { target: "Header.tsx:3:5", kind: "spacing" });
    expect(res).toMatchObject({ file: "Header.tsx", src: "Header.tsx:4:5", tag: "h1", kind: "spacing", how: "comment", files: ["Header.tsx"] });
    expect(res.diff.added).toBe(1);
    expect(readFileSync(join(root, "Header.tsx"), "utf8")).toContain("    {/* inspa-ignore-next-line spacing */}\n    <h1 ");
    expect(await intentionalAt(root, ["Header.tsx:4:5", "Header.tsx:5:5", "Missing.tsx:1:1", "not a src"])).toEqual({ "Header.tsx:4:5": ["spacing"] });
  });

  it("refuses a dependency, a file outside the project and a missing file without writing", async () => {
    setup("const A = () => <b />;\n");
    await expect(markIntentionalOnDisk(root, { target: "node_modules/x/B.tsx:1:1", kind: "color" })).rejects.toMatchObject({ reason: "dependency" });
    await expect(markIntentionalOnDisk(root, { target: "../outside.tsx:1:1", kind: "color" })).rejects.toMatchObject({ reason: "invalid" });
    await expect(markIntentionalOnDisk(root, { target: "Nope.tsx:1:1", kind: "color" })).rejects.toMatchObject({ reason: "not-found" });
  });
});
