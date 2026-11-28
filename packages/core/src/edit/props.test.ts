import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { editJsxProp, inspectProps, parsePropValue, PropEditError, propValueLabel, readJsxProps, rewriteJsxProp, type PropValue } from "../index.js";

function at(code: string, needle: string): [number, number] {
  const i = code.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i).split("\n");
  return [before.length, before[before.length - 1]!.length + 1];
}

function set(code: string, needle: string, name: string, value: PropValue): string {
  const [l, c] = at(code, needle);
  return rewriteJsxProp(code, "src/App.tsx", l, c, name, value);
}

function refusal(code: string, needle: string, name: string, value: PropValue): PropEditError {
  try {
    set(code, needle, name, value);
  } catch (e) {
    expect(e).toBeInstanceOf(PropEditError);
    return e as PropEditError;
  }
  throw new Error("expected a refusal");
}

const str = (value: string): PropValue => ({ kind: "string", value });

describe("rewriteJsxProp: change", () => {
  it("changes a string attribute and nothing else", () => {
    const code = `export const A = () => (\n  <div>\n    <Button variant="primary" size="sm">Save</Button>\n    <Button variant="primary">Cancel</Button>\n  </div>\n);\n`;
    const out = set(code, `<Button variant="primary" size`, "variant", str("secondary"));
    expect(out).toBe(code.replace(`<Button variant="primary" size`, `<Button variant="secondary" size`));
    // The other instance is untouched.
    expect(out).toContain(`<Button variant="primary">Cancel</Button>`);
  });

  it("keeps single quotes, and switches quotes when the value contains one", () => {
    expect(set(`const a = <B v='x' />;`, "<B", "v", str("y"))).toBe(`const a = <B v='y' />;`);
    expect(set(`const a = <B v='x' />;`, "<B", "v", str("it's"))).toBe(`const a = <B v="it's" />;`);
    expect(set(`const a = <B v="x" />;`, "<B", "v", str(`say "hi"`))).toBe(`const a = <B v='say "hi"' />;`);
    expect(set(`const a = <B v="x" />;`, "<B", "v", str(`it's "x"`))).toBe(`const a = <B v={"it's \\"x\\""} />;`);
  });

  it("changes a string literal in braces in place", () => {
    expect(set(`const a = <B v={"x"} />;`, "<B", "v", str("y"))).toBe(`const a = <B v={"y"} />;`);
    expect(set(`const a = <B v={ 'x' } />;`, "<B", "v", str("y"))).toBe(`const a = <B v={ 'y' } />;`);
  });

  it("string → expression and expression → string", () => {
    expect(set(`const a = <B v="x" />;`, "<B", "v", { kind: "expression", code: "kind" })).toBe(`const a = <B v={kind} />;`);
    expect(set(`const a = <B v={kind ?? "x"} />;`, "<B", "v", str("y"))).toBe(`const a = <B v="y" />;`);
  });

  it("booleans: true is bare, false is {false}", () => {
    expect(set(`const a = <B disabled />;`, "<B", "disabled", { kind: "boolean", value: false })).toBe(`const a = <B disabled={false} />;`);
    expect(set(`const a = <B disabled={false} />;`, "<B", "disabled", { kind: "boolean", value: true })).toBe(`const a = <B disabled />;`);
    expect(set(`const a = <B disabled={busy} x />;`, "<B", "disabled", { kind: "boolean", value: true })).toBe(`const a = <B disabled x />;`);
  });

  it("numbers", () => {
    expect(set(`const a = <B n={1} />;`, "<B", "n", { kind: "number", value: 3 })).toBe(`const a = <B n={3} />;`);
    expect(set(`const a = <B n="1" />;`, "<B", "n", { kind: "number", value: -2.5 })).toBe(`const a = <B n={-2.5} />;`);
  });

  it("edits the last of duplicate attributes (the one React uses)", () => {
    expect(set(`const a = <B v="a" v="b" />;`, "<B", "v", str("c"))).toBe(`const a = <B v="a" v="c" />;`);
  });

  it("works on an element with children and keeps comments", () => {
    const code = `const a = (\n  <B\n    // the main action\n    v="a" /* why */\n    onClick={save}\n  >\n    Save\n  </B>\n);\n`;
    expect(set(code, "<B", "v", str("b"))).toBe(code.replace(`v="a"`, `v="b"`));
  });
});

describe("rewriteJsxProp: add", () => {
  it("adds after the last attribute on one line", () => {
    expect(set(`const a = <B x="1">Hi</B>;`, "<B", "v", str("y"))).toBe(`const a = <B x="1" v="y">Hi</B>;`);
  });

  it("adds after the tag name (and type arguments) when there are no attributes", () => {
    expect(set(`const a = <B>Hi</B>;`, "<B", "v", str("y"))).toBe(`const a = <B v="y">Hi</B>;`);
    expect(set(`const a = <B />;`, "<B", "on", { kind: "boolean", value: true })).toBe(`const a = <B on />;`);
    expect(set(`const a = <B<string> />;`, "<B", "v", str("y"))).toBe(`const a = <B<string> v="y" />;`);
  });

  it("adds on its own line, with the same indent, when attributes are one per line", () => {
    const code = `const a = (\n  <B\n    x="1"\n    y={2}\n  >\n    Hi\n  </B>\n);\n`;
    expect(set(code, "<B", "v", str("z"))).toBe(code.replace(`    y={2}\n`, `    y={2}\n    v="z"\n`));
  });

  it("adds after a spread so it wins over it", () => {
    expect(set(`const a = <B {...rest} />;`, "<B", "v", str("y"))).toBe(`const a = <B {...rest} v="y" />;`);
  });
});

describe("rewriteJsxProp: remove", () => {
  it("removes the attribute and the space before it", () => {
    expect(set(`const a = <B x="1" v="y" z />;`, "<B", "v", { kind: "remove" })).toBe(`const a = <B x="1" z />;`);
    expect(set(`const a = <B v="y">Hi</B>;`, "<B", "v", { kind: "remove" })).toBe(`const a = <B>Hi</B>;`);
  });

  it("removes a whole line in a multi-line tag, leaving no blank line", () => {
    const code = `const a = (\n  <B\n    x="1"\n    v="y"\n    z\n  />\n);\n`;
    expect(set(code, "<B", "v", { kind: "remove" })).toBe(code.replace(`    v="y"\n`, ""));
  });

  it("keeps a comment before the removed attribute", () => {
    expect(set(`const a = <B /* c */ v="y" />;`, "<B", "v", { kind: "remove" })).toBe(`const a = <B /* c */ />;`);
  });
});

describe("rewriteJsxProp: refusals", () => {
  it("refuses unchanged values, removing a missing prop, bad names and bad code", () => {
    expect(refusal(`const a = <B v="x" />;`, "<B", "v", str("x")).reason).toBe("unchanged");
    expect(refusal(`const a = <B on />;`, "<B", "on", { kind: "boolean", value: true }).reason).toBe("unchanged");
    expect(refusal(`const a = <B />;`, "<B", "v", { kind: "remove" }).reason).toBe("unchanged");
    expect(refusal(`const a = <B />;`, "<B", "1x", str("a")).reason).toBe("invalid");
    expect(refusal(`const a = <B />;`, "<B", "children", str("a")).reason).toBe("invalid");
    expect(refusal(`const a = <B />;`, "<B", "v", { kind: "expression", code: "a; b" }).reason).toBe("invalid");
    expect(refusal(`const a = <B />;`, "<B", "v", { kind: "expression", code: "  " }).reason).toBe("invalid");
  });

  it("refuses when no element starts at the location", () => {
    expect(() => rewriteJsxProp(`const a = <B />;\n`, "src/App.tsx", 1, 3, "v", str("x"))).toThrow(/No JSX element/);
  });
});

describe("readJsxProps", () => {
  it("lists attributes with their kinds, last duplicate winning, and spreads", () => {
    const code = `const a = <Ui.B v="a" on n={2} m={-1} off={false} s={"q"} e={x.y} v="b" {...rest} />;`;
    const info = readJsxProps(code, "src/App.tsx", 1, 11);
    expect(info.tag).toBe("Ui.B");
    expect(info.spreads).toEqual(["{...rest}"]);
    expect(info.props.map((p) => [p.name, p.kind, p.value])).toEqual([
      ["on", "boolean", "true"],
      ["n", "number", "2"],
      ["m", "number", "-1"],
      ["off", "boolean", "false"],
      ["s", "string", "q"],
      ["e", "expression", "x.y"],
      ["v", "string", "b"],
    ]);
  });
});

describe("labels and parsing", () => {
  it("propValueLabel", () => {
    expect(propValueLabel(str("a"))).toBe(`"a"`);
    expect(propValueLabel({ kind: "boolean", value: true })).toBe("true");
    expect(propValueLabel({ kind: "number", value: 3 })).toBe("{3}");
    expect(propValueLabel({ kind: "expression", code: " x " })).toBe("{x}");
    expect(propValueLabel({ kind: "remove" })).toBe("(removed)");
    expect(propValueLabel(undefined)).toBe("(not set)");
  });

  it("parsePropValue rejects malformed values", () => {
    expect(parsePropValue({ kind: "string", value: "a" })).toEqual(str("a"));
    expect(parsePropValue({ kind: "remove" })).toEqual({ kind: "remove" });
    expect(parsePropValue({ kind: "string", value: 1 })).toBeNull();
    expect(parsePropValue({ kind: "number", value: Infinity })).toBeNull();
    expect(parsePropValue("x")).toBeNull();
    expect(parsePropValue({ kind: "eval" })).toBeNull();
  });
});

describe("editJsxProp (on disk)", () => {
  let root: string | undefined;
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  it("rewrites the file, returns a diff, and refuses stale expectations", async () => {
    root = await mkdtemp(join(tmpdir(), "inspa-props-"));
    await mkdir(join(root, "src"));
    const code = `export const A = () => (\n  <div>\n    <Button variant="primary">Save</Button>\n  </div>\n);\n`;
    await writeFile(join(root, "src/A.tsx"), code);
    const src = "src/A.tsx:3:5";
    expect((await inspectProps(root, src)).props[0]).toMatchObject({ name: "variant", value: "primary" });
    await expect(editJsxProp(root, { src, name: "variant", value: str("secondary"), expect: "ghost" })).rejects.toMatchObject({ reason: "stale" });
    await expect(editJsxProp(root, { src, name: "size", value: str("sm"), expect: "md" })).rejects.toMatchObject({ reason: "stale" });
    const r = await editJsxProp(root, { src, name: "variant", value: str("secondary"), expect: "primary" });
    expect(r.file).toBe("src/A.tsx");
    expect(r.old?.value).toBe("primary");
    expect(r.diff.added).toBe(1);
    expect(r.diff.removed).toBe(1);
    expect(await readFile(join(root, "src/A.tsx"), "utf8")).toBe(code.replace("primary", "secondary"));
    await editJsxProp(root, { src, name: "size", value: str("sm"), expect: null });
    expect(await readFile(join(root, "src/A.tsx"), "utf8")).toContain(`<Button variant="secondary" size="sm">`);
  });

  it("refuses paths outside the root", async () => {
    root = await mkdtemp(join(tmpdir(), "inspa-props-"));
    await expect(editJsxProp(root, { src: "../x.tsx:1:1", name: "v", value: str("a") })).rejects.toThrow();
  });
});
