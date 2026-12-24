import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { editStyleRule, StyleRuleError } from "../index.js";
import { inlineStyleEdit } from "./inline-style.js";

const edit = (code: string, changes: Record<string, string>, at = [1, 11] as const) =>
  inlineStyleEdit(
    code,
    "src/A.tsx",
    at[0],
    at[1],
    Object.entries(changes).map(([prop, value]) => ({ prop, value })),
  );
/** `const a = <tag attrs />;` before and after. */
const one = (attrs: string, changes: Record<string, string>) => {
  const r = edit(`const a = <p ${attrs} />;`, changes);
  return r && "code" in r ? r.code.slice("const a = <p ".length, -" />;".length) : r && r.reason;
};

describe("inlineStyleEdit", () => {
  it("changes the value that is there, and adds one that isn't", () => {
    expect(one(`style={{ margin: 0, color: "var(--color-text)" }}`, { color: "var(--color-accent)" })).toBe(
      `style={{ margin: 0, color: "var(--color-accent)" }}`,
    );
    expect(one(`style={{ margin: 0 }}`, { color: "red", "font-weight": "500" })).toBe(`style={{ margin: 0, color: "red", fontWeight: 500 }}`);
    expect(one(`style={{}}`, { color: "red" })).toBe(`style={{ color: "red" }}`);
  });

  it("writes a number where one was, and the file's own quotes", () => {
    expect(one(`style={{ width: 40, fontWeight: 600 }}`, { width: "48px", "font-weight": "700" })).toBe(`style={{ width: 48, fontWeight: 700 }}`);
    expect(one(`style={{ width: 40 }}`, { width: "50%" })).toBe(`style={{ width: "50%" }}`);
    expect(one(`style={{ color: 'red' }}`, { color: "blue", "font-family": '"Open Sans", serif' })).toBe(
      `style={{ color: 'blue', fontFamily: '"Open Sans", serif' }}`,
    );
  });

  it("puts a new line in an object written over lines", () => {
    const r = edit(`const a = <p\n  style={{\n    margin: 0,\n    ...style,\n  }}\n/>;`, { color: "red" });
    expect(r).toMatchObject({ forwards: true, before: [null] });
    expect((r as { code: string }).code).toBe(`const a = <p\n  style={{\n    margin: 0,\n    color: "red",\n    ...style,\n  }}\n/>;`);
  });

  it("changes one part of a border, or several at once, and a background that is one color", () => {
    expect(one(`style={{ border: "1px solid var(--line)" }}`, { "border-color": "red" })).toBe(`style={{ border: "1px solid red" }}`);
    expect(one(`style={{ background: "white" }}`, { "background-image": "linear-gradient(red, blue)" })).toBe(
      `style={{ background: "white", backgroundImage: "linear-gradient(red, blue)" }}`,
    );
    expect(one(`style={{ background: "linear-gradient(red, blue)" }}`, { "background-image": "none", "background-color": "red" })).toBe(
      `style={{ background: "none", backgroundColor: "red" }}`,
    );
    expect(one(`style={{ border: "1px solid var(--line)" }}`, { "border-color": "red", "border-width": "2px" })).toBe(`style={{ border: "2px solid red" }}`);
    expect(one(`style={{ background: "white" }}`, { "background-color": "red" })).toBe(`style={{ background: "red" }}`);
    expect(one(`style={{ background: "url(a.png) no-repeat" }}`, { "background-color": "red" })).toBe("mismatch");
    expect(one(`style={{ border: "none" }}`, { "border-width": "1px", "border-style": "solid", "border-color": "red" })).toBe(
      `style={{ border: "1px solid red" }}`,
    );
  });

  it("leaves what is worked out in the code to the agent", () => {
    expect(one(`style={{ color: on ? "red" : "blue" }}`, { color: "green" })).toBe("mismatch");
    expect(one(`style={cell}`, { color: "green" })).toBe("mismatch");
    expect(one(`style={{ color: "red" }} {...rest}`, { color: "green" })).toBe("mismatch");
    expect(one(`style={{ paddingLeft: 4 }}`, { padding: "8px" })).toBe("mismatch");
    // What it shares with others may hold the color; one set after that is sure.
    expect(one(`style={{ color: "red", ...cell }}`, { color: "green" })).toBe("mismatch");
    expect(one(`style={{ ...cell, margin: 0 }}`, { color: "green" })).toBe(`style={{ ...cell, margin: 0, color: "green" }}`);
    expect(one(`style={{ color: "red" }}`, { color: "red" })).toBe("unchanged");
  });

  it("gives a plain element its first style only in a file with inline styles and no classes", () => {
    const styled = `const a = <p>One</p>;\nconst b = <i style={{ margin: 0 }} />;`;
    expect(edit(styled, { color: "red" })).toMatchObject({ code: styled.replace("<p>", `<p style={{ color: "red" }}>`) });
    expect(edit(`const a = <p>One</p>;`, { color: "red" })).toBeNull();
    expect(edit(styled.replace("<p>", `<p className="x">`), { color: "red" })).toBeNull();
  });
});

describe("editStyleRule on inline styles", () => {
  let dir = "";
  afterEach(() => rm(dir, { recursive: true, force: true }));
  const BUTTON = `export function Button({ style, ...rest }) {\n  return <button {...rest} style={{ height: 36, color: rest.on ? "red" : "blue", ...style }} />;\n}\n`;
  const CARD = `export const Card = ({ children }) => (\n  <section style={{ padding: "var(--space-2)" }}>{children}</section>\n);\n`;
  const PAGE = `export const Page = () => (\n  <main>\n    <Button>Save</Button>\n    <Button>Cancel</Button>\n    <Card>One</Card>\n  </main>\n);\n`;
  const setup = async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-inline-"));
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "src/Button.tsx"), BUTTON);
    await writeFile(join(dir, "src/Card.tsx"), CARD);
    await writeFile(join(dir, "src/Page.tsx"), PAGE);
  };
  const read = (f: string) => readFile(join(dir, "src", f), "utf8");
  const color = [{ prop: "color", value: "green", from: "rgb(0, 0, 255)" }];

  it("writes the one that was picked where it is used, when the component hands its style on", async () => {
    await setup();
    const r = await editStyleRule(dir, { src: "src/Button.tsx:2:10", usage: "src/Page.tsx:3:5", only: true, changes: color }, []);
    expect(r).toMatchObject({ files: ["src/Page.tsx"], changes: [{ prop: "color", selector: "<Button>", before: null, after: "green" }] });
    expect(r.diffs[0]!.diff).toContain(`+    <Button style={{ color: "green" }}>Save</Button>`);
    expect(await read("Page.tsx")).toContain(`<Button>Cancel</Button>`);
    expect(await read("Button.tsx")).toBe(BUTTON);
  });

  it("changes the component for all of them, but not when only one was asked for", async () => {
    await setup();
    const req = { src: "src/Card.tsx:2:3", usage: "src/Page.tsx:5:5", changes: [{ prop: "padding", value: "var(--space-3)", from: "8px" }] };
    await expect(editStyleRule(dir, { ...req, only: true }, [])).rejects.toMatchObject({ reason: "shared" });
    expect(await read("Card.tsx")).toBe(CARD);
    await editStyleRule(dir, req, []);
    expect(await read("Card.tsx")).toContain(`padding: "var(--space-3)"`);
  });

  it("refuses one size or theme, which an inline style can't hold", async () => {
    await setup();
    const req = { src: "src/Card.tsx:2:3", changes: color };
    await expect(editStyleRule(dir, { ...req, media: "(max-width: 767px)" }, [])).rejects.toBeInstanceOf(StyleRuleError);
    await expect(editStyleRule(dir, { ...req, themes: ["dark"] }, [])).rejects.toMatchObject({ reason: "ambiguous" });
    expect(await read("Card.tsx")).toBe(CARD);
  });
});
