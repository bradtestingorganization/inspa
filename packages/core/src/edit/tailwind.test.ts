import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectTailwind, tailwindTokens, themeFrom, themeDeclarations } from "../tailwind/theme.js";
import { editTailwindClasses, rewriteTailwindClassName, TailwindEditError, tailwindEditSummary } from "./tailwind.js";

const theme = themeFrom(themeDeclarations("@theme { --spacing: 0.25rem; --color-blue-600: #2563eb; --radius-md: 0.375rem; }"), 4);
const pad = [{ prop: "padding", value: "24px" }];

function rewrite(code: string, line: number, column: number, changes = pad) {
  return rewriteTailwindClassName(code, "src/A.tsx", line, column, changes, theme);
}

function refusal(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof TailwindEditError) return e.reason;
    throw e;
  }
  return undefined;
}

describe("rewriteTailwindClassName", () => {
  it("rewrites a string-literal className in place, nothing else changes", () => {
    const code = `export const A = () => (\n  <div className="flex p-4 rounded-md">\n    <span className="p-4">x</span>\n  </div>\n);\n`;
    const r = rewrite(code, 2, 3);
    expect(r.code).toBe(code.replace('"flex p-4 rounded-md"', '"flex p-6 rounded-md"'));
    expect(r.before).toBe("flex p-4 rounded-md");
    expect(r.after).toBe("flex p-6 rounded-md");
    expect(r.tag).toBe("div");
  });

  it("keeps braces and quote style of {'…'} and {`…`}", () => {
    expect(rewrite(`const a = <div className={'p-4'} />;`, 1, 11).code).toBe(`const a = <div className={'p-6'} />;`);
    expect(rewrite("const a = <div className={`p-4 m-1`} />;", 1, 11).code).toBe("const a = <div className={`p-6 m-1`} />;");
  });

  it("edits cn()/clsx() string args: removes the old utility, adds to the last literal, keeps conditionals", () => {
    const code = `const a = <div className={cn("p-4 flex", on && "p-2", "rounded-md")} />;`;
    const r = rewrite(code, 1, 11);
    expect(r.code).toBe(`const a = <div className={cn("flex", on && "p-2", "rounded-md p-6")} />;`);
  });

  it("adds className to a plain element without one", () => {
    expect(rewrite(`const a = <section id="x">hi</section>;`, 1, 11).code).toBe(`const a = <section className="p-6" id="x">hi</section>;`);
  });

  it("refuses non-literal classNames and components without one", () => {
    expect(refusal(() => rewrite("const a = <div className={`p-4 ${x}`} />;", 1, 11))).toBe("expression");
    expect(refusal(() => rewrite(`const a = <div className={styles.box} />;`, 1, 11))).toBe("expression");
    expect(refusal(() => rewrite(`const a = <div className={cn(base)} />;`, 1, 11))).toBe("expression");
    expect(refusal(() => rewrite(`const a = <Card />;`, 1, 11))).toBe("no-classname");
    expect(refusal(() => rewrite(`const a = <div className="p-6" />;`, 1, 11))).toBe("unchanged");
    expect(refusal(() => rewrite(`const a = <div className="p-4" />;`, 1, 11, [{ prop: "box-sizing", value: "border-box" }]))).toBe("unsupported");
    expect(refusal(() => rewrite(`const a = <div className="p-4" />;`, 3, 1))).toBe("not-found");
  });
});

describe("editTailwindClasses", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  it("writes every item (bottom-up in one file) and reports a diff and summary", async () => {
    dir = mkdtempSync(join(tmpdir(), "tw-edit-"));
    mkdirSync(join(dir, "src"));
    const file = join(dir, "src", "A.tsx");
    writeFileSync(file, `export const A = () => (\n  <div className="p-4">\n    <p className="text-sm">x</p>\n  </div>\n);\n`);
    const r = await editTailwindClasses(
      dir,
      [
        { src: "src/A.tsx:2:3", changes: pad },
        { src: "src/A.tsx:3:5", changes: [{ prop: "background-color", value: "#2563eb" }] },
      ],
      theme,
    );
    expect(readFileSync(file, "utf8")).toContain(`<div className="p-6">`);
    expect(readFileSync(file, "utf8")).toContain(`<p className="text-sm bg-blue-600">`);
    expect(r.files).toEqual(["src/A.tsx"]);
    expect(r.diffs[0]!.added).toBe(2);
    expect(tailwindEditSummary(r)).toBe("<div> p-4 → p-6; <p> bg-blue-600 (Tailwind classes)");
  });

  it("changes the project's own size (`tablet:`) where that one shows", async () => {
    dir = mkdtempSync(join(tmpdir(), "tw-edit-"));
    writeFileSync(join(dir, "app.css"), `@import "tailwindcss";\n@theme { --breakpoint-tablet: 56.25rem; }\n`);
    const file = join(dir, "A.tsx");
    writeFileSync(file, `export const A = () => <p className="p-4 tablet:p-8 min-[1300px]:p-10">x</p>;\n`);
    const at = (width: number) => editTailwindClasses(dir, [{ src: "A.tsx:1:24", width, changes: pad }], theme);
    await at(1000);
    expect(readFileSync(file, "utf8")).toContain(`"p-4 tablet:p-6 min-[1300px]:p-10"`);
    await at(1440);
    expect(readFileSync(file, "utf8")).toContain(`"p-4 tablet:p-6 min-[1300px]:p-6"`);
  });

  it("changes what an inline style sets there, where a class would not show", async () => {
    dir = mkdtempSync(join(tmpdir(), "tw-edit-"));
    const file = join(dir, "A.tsx");
    const at = (style: string) => `export const A = () => <p className="p-4" style={{ ${style} }}>x</p>;\n`;
    const edit = (changes: Array<{ prop: string; value: string; state?: string }>) => editTailwindClasses(dir, [{ src: "A.tsx:1:24", changes }], theme);
    writeFileSync(file, at(`padding: 16, background: "white"`));
    await edit([
      { prop: "background-color", value: "#2563eb" },
      { prop: "padding-left", value: "8px" },
      { prop: "text-align", value: "center" },
    ]);
    expect(readFileSync(file, "utf8")).toBe(
      `export const A = () => <p className="p-4 text-center" style={{ padding: 16, background: "#2563eb", paddingLeft: "8px" }}>x</p>;\n`,
    );
    // `background: white` takes a class's picture away too.
    writeFileSync(file, at(`background: "white"`));
    await edit([{ prop: "background-image", value: "linear-gradient(red, blue)" }]);
    expect(readFileSync(file, "utf8")).toContain(`style={{ background: "white", backgroundImage: "linear-gradient(red, blue)" }}`);
    // Worked out in the code: the agent's. A hover is a class whatever the style says.
    writeFileSync(file, at(`color: tone`));
    await expect(edit([{ prop: "color", value: "#2563eb" }])).rejects.toMatchObject({ reason: "expression" });
    await edit([{ prop: "background-color", value: "#2563eb" }]);
    expect(readFileSync(file, "utf8")).toContain(`className="p-4 bg-blue-600"`);
  });

  it("adds a className to a component's call site only when the component passes it on", async () => {
    dir = mkdtempSync(join(tmpdir(), "tw-edit-"));
    mkdirSync(join(dir, "src"));
    writeFileSync(
      join(dir, "src", "B.tsx"),
      `export const B = ({ className, ...p }) => <button className={cn("p-4", className)} {...p} />;\nexport const C = () => <i className="p-4" />;\n`,
    );
    const file = join(dir, "src", "A.tsx");
    const code = "export const A = () => <B>x</B>;\n";
    writeFileSync(file, code);
    const at = { src: "src/A.tsx:1:24", changes: pad };
    await expect(editTailwindClasses(dir, [{ ...at, definition: "src/B.tsx:2:24" }], theme)).rejects.toMatchObject({ reason: "no-classname" });
    expect(readFileSync(file, "utf8")).toBe(code);
    await editTailwindClasses(dir, [{ ...at, definition: "src/B.tsx:1:43" }], theme);
    expect(readFileSync(file, "utf8")).toBe(`export const A = () => <B className="p-6">x</B>;\n`);
  });

  it("writes nothing when one item is refused", async () => {
    dir = mkdtempSync(join(tmpdir(), "tw-edit-"));
    mkdirSync(join(dir, "src"));
    const file = join(dir, "src", "A.tsx");
    const code = `export const A = () => <div className="p-4"><b className={x} /></div>;\n`;
    writeFileSync(file, code);
    await expect(
      editTailwindClasses(
        dir,
        [
          { src: "src/A.tsx:1:24", changes: pad },
          { src: "src/A.tsx:1:45", changes: pad },
        ],
        theme,
      ),
    ).rejects.toMatchObject({ reason: "expression" });
    expect(readFileSync(file, "utf8")).toBe(code);
  });
});

describe("detectTailwind", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  it("is null without Tailwind", () => {
    dir = mkdtempSync(join(tmpdir(), "tw-detect-"));
    writeFileSync(join(dir, "index.css"), "body { margin: 0 }");
    expect(detectTailwind(dir)).toBeNull();
  });

  it("finds v4 by @import and overlays the project's @theme", () => {
    dir = mkdtempSync(join(tmpdir(), "tw-detect-"));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "index.css"), `@import "tailwindcss";\n@theme { --color-brand: #ff3366; --spacing: 5px; }\n`);
    const info = detectTailwind(dir)!;
    expect(info.version).toBe(4);
    expect(info.file).toBe("src/index.css");
    expect(info.theme.colors.brand).toBe("#ff3366");
    expect(info.theme.spacingPx).toBe(5);
    expect(info.theme.radius.md).toBe(6);
    const tokens = tailwindTokens(info.theme);
    expect(tokens).toContainEqual({ name: "--spacing-4", value: "20px" });
    expect(tokens).toContainEqual({ name: "--spacing-0_5", value: "2.5px" });
    expect(tokens).toContainEqual({ name: "--color-brand", value: "#ff3366" });
    expect(tokens).toContainEqual({ name: "--text-sm", value: "14px" });
  });

  it("finds v3 by its config file", () => {
    dir = mkdtempSync(join(tmpdir(), "tw-detect-"));
    writeFileSync(join(dir, "tailwind.config.js"), "export default { content: [] };\n");
    const info = detectTailwind(dir)!;
    expect(info.version).toBe(3);
    expect(info.file).toBe("tailwind.config.js");
    expect(info.theme.fontSize.sm).toBe(14);
  });

  it("reads a v3 config's theme.extend into the scale (#444: bg-brand is a token)", () => {
    dir = mkdtempSync(join(tmpdir(), "tw-detect-"));
    const brand = `#${"ff3366"}`;
    writeFileSync(
      join(dir, "tailwind.config.js"),
      `module.exports = { content: [], theme: { extend: { colors: { brand: "${brand}" }, spacing: { gutter: "20px" } } } };\n`,
    );
    const info = detectTailwind(dir)!;
    expect(info.version).toBe(3);
    expect(info.theme.colors.brand).toBe(brand);
    expect(info.theme.spacing.gutter).toBe(20);
    expect(info.theme.radius.md).toBe(6);
    expect(tailwindTokens(info.theme)).toContainEqual({ name: "--color-brand", value: brand });
  });
});

describe("a component whose classes are all computed (every use changes)", () => {
  const edit = (code: string, value = "700") =>
    rewriteTailwindClassName(code, "Button.tsx", 1, code.indexOf("<") + 1, [{ prop: "font-weight", value }], theme).code;
  it("takes a string before the className each use passes", () => {
    const code = "const B = () => <Comp className={cn(buttonVariants({ variant, size, className }))} {...props} />;";
    const once = edit(code);
    expect(once).toBe('const B = () => <Comp className={cn(buttonVariants({ variant, size }), "font-[700]", className)} {...props} />;');
    // The next change is written over it.
    expect(edit(once, "600")).toBe(once.replace("font-[700]", "font-[600]"));
    expect(edit("const B = () => <b className={cn(styles(), className)} />;")).toBe('const B = () => <b className={cn(styles(), "font-[700]", className)} />;');
  });
});
