import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { layoutPrimitiveNames, unwrapElement, UnwrapError, unwrapJsxElement, unwrapStepPrompt } from "./unwrap.js";
import { pickLayoutPrimitive, wrapJsxSiblings, type PrimitiveCandidate } from "./wrap.js";

/** 1-based line/column of the first `needle` in `code` (after `from`). */
function at(code: string, needle: string, from = 0): { line: number; column: number } {
  const i = code.indexOf(needle, from);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i);
  return { line: before.split("\n").length, column: i - (before.lastIndexOf("\n") + 1) + 1 };
}

const STACK: PrimitiveCandidate = {
  name: "Stack",
  file: "src/components/Stack.tsx",
  props: [
    { name: "direction", type: '"row" | "column"', values: ["row", "column"] },
    { name: "gap", type: "string" },
  ],
};

function refusal(fn: () => unknown): UnwrapError {
  try {
    fn();
  } catch (e) {
    if (e instanceof UnwrapError) return e;
    throw e;
  }
  throw new Error("expected a refusal");
}

describe("unwrapJsxElement", () => {
  it("replaces a div wrapper with its children, one level out, keeping text, expressions and comments", () => {
    const code = [
      "export function A({ n }: { n: number }) {",
      "  return (",
      "    <main>",
      '      <div className="toolbar">',
      '        <Button variant="secondary">Export</Button>',
      "        {/* the main action */}",
      "        Total: {n}",
      "        <Button>",
      "          New invoice",
      "        </Button>",
      "      </div>",
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n");
    const r = unwrapJsxElement(code, "src/A.tsx", at(code, '<div className="toolbar">'));
    expect(r.code).toBe(
      [
        "export function A({ n }: { n: number }) {",
        "  return (",
        "    <main>",
        '      <Button variant="secondary">Export</Button>',
        "      {/* the main action */}",
        "      Total: {n}",
        "      <Button>",
        "        New invoice",
        "      </Button>",
        "    </main>",
        "  );",
        "}",
        "",
      ].join("\n"),
    );
    expect(r).toMatchObject({ line: 4, column: 7, tag: "div", count: 5, fragment: false });
    expect(r.importRemoved).toBeUndefined();
  });

  it("unwraps the layout primitive and drops its import when nothing else uses it", () => {
    const code = [
      'import { Button } from "../components/Button.js";',
      'import { Stack } from "../components/Stack.js";',
      "",
      "export const T = () => (",
      "  <section>",
      '    <Stack direction="row" gap="var(--space-2)">',
      "      <Button />",
      "      <Button />",
      "    </Stack>",
      "  </section>",
      ");",
      "",
    ].join("\n");
    const r = unwrapJsxElement(code, "src/billing/T.tsx", at(code, "<Stack"), { primitives: ["Stack"] });
    expect(r.code).toBe(
      ['import { Button } from "../components/Button.js";', "", "export const T = () => (", "  <section>", "    <Button />", "    <Button />", "  </section>", ");", ""].join(
        "\n",
      ),
    );
    expect(r).toMatchObject({ tag: "Stack", importRemoved: "Stack", line: 5, column: 5 });
  });

  it("keeps the primitive's import when another Stack still uses it, and drops only its specifier from a shared import", () => {
    const code = [
      'import { Stack, Text } from "./ui";',
      "export const T = () => (",
      "  <Stack>",
      "    <Stack>",
      "      <Text />",
      "    </Stack>",
      "  </Stack>",
      ");",
    ].join("\n");
    const inner = unwrapJsxElement(code, "src/T.tsx", at(code, "<Stack>", code.indexOf("<Stack>") + 1), { primitives: ["Stack"] });
    expect(inner.code).toContain('import { Stack, Text } from "./ui";');
    expect(inner.importRemoved).toBeUndefined();
    const solo = ['import { Stack, Text } from "./ui";', "export const T = () => (", "  <section>", "    <Stack>", "      <Text />", "    </Stack>", "  </section>", ");"].join("\n");
    const r = unwrapJsxElement(solo, "src/T.tsx", at(solo, "<Stack>"), { primitives: ["Stack"] });
    expect(r.code.split("\n")[0]).toBe('import { Text } from "./ui";');
    expect(r.code).toContain("  <section>\n    <Text />\n  </section>");
  });

  it("unwraps an inline wrapper without touching the surrounding whitespace", () => {
    const code = 'const x = <p>Hello <span className="b">dear <b>you</b></span>!</p>;\n';
    const r = unwrapJsxElement(code, "src/X.tsx", at(code, "<span"));
    expect(r.code).toBe("const x = <p>Hello dear <b>you</b>!</p>;\n");
    expect(r).toMatchObject({ tag: "span", count: 2, fragment: false });
  });

  it("a component's root with one child becomes that child; with several it becomes a fragment, and the step says so", () => {
    const one = ["function A() {", "  return (", "    <div>", "      <Card />", "    </div>", "  );", "}", ""].join("\n");
    expect(unwrapJsxElement(one, "src/A.tsx", at(one, "<div>")).code).toBe(["function A() {", "  return (", "    <Card />", "  );", "}", ""].join("\n"));

    const two = ["function A() {", "  return (", "    <div>", "      <Card />", "      <Card />", "    </div>", "  );", "}", ""].join("\n");
    const r = unwrapJsxElement(two, "src/A.tsx", at(two, "<div>"));
    expect(r.fragment).toBe(true);
    expect(r.code).toBe(["function A() {", "  return (", "    <>", "      <Card />", "      <Card />", "    </>", "  );", "}", ""].join("\n"));
    expect(unwrapStepPrompt(r.tag, r.fragment)).toMatch(/^Unwrap <div> \(kept a <> fragment/);
    expect(unwrapStepPrompt("Stack")).toBe("Unwrap <Stack>");

    // Text alone can't be returned as JSX either.
    const text = "const L = () => <span>Hi</span>;\n";
    expect(unwrapJsxElement(text, "src/L.tsx", at(text, "<span>")).code).toBe("const L = () => <>Hi</>;\n");
  });

  it("refuses a component instance, an element without children and a keyed list item, changing nothing", () => {
    const code = [
      "const P = () => (",
      "  <main>",
      "    <Card title=\"x\">",
      "      <p>a</p>",
      "    </Card>",
      "    <div></div>",
      "    <hr />",
      "    <Stack>",
      "      <p>b</p>",
      "    </Stack>",
      "    {items.map((i) => (",
      "      <li key={i}>",
      "        {i}",
      "      </li>",
      "    ))}",
      "  </main>",
      ");",
    ].join("\n");
    expect(refusal(() => unwrapJsxElement(code, "src/P.tsx", at(code, "<Card"))).reason).toBe("component");
    // Stack is only a layout primitive when the catalog says so.
    expect(refusal(() => unwrapJsxElement(code, "src/P.tsx", at(code, "<Stack>"))).reason).toBe("component");
    expect(refusal(() => unwrapJsxElement(code, "src/P.tsx", at(code, "<Card"), { primitives: ["Stack"] })).message).toMatch(/renders its own markup/);
    expect(refusal(() => unwrapJsxElement(code, "src/P.tsx", at(code, "<div></div>"))).reason).toBe("empty");
    expect(refusal(() => unwrapJsxElement(code, "src/P.tsx", at(code, "<hr"))).reason).toBe("empty");
    expect(refusal(() => unwrapJsxElement(code, "src/P.tsx", at(code, "<li"))).reason).toBe("list");
    expect(refusal(() => unwrapJsxElement(code, "src/P.tsx", { line: 99, column: 1 })).reason).toBe("not-found");
  });

  it("round trip: wrap then unwrap returns the original file byte for byte", () => {
    const cases: Array<{ code: string; file: string; a: string; b: string; withPrimitive: boolean }> = [
      {
        file: "src/A.tsx",
        withPrimitive: false,
        a: "<Button variant",
        b: "<Button>",
        code: [
          "export function A() {",
          "  return (",
          "    <div>",
          '      <Button variant="secondary">Export</Button>',
          "      {/* between */}",
          "      <Button>",
          "        New invoice",
          "",
          "      </Button>",
          "    </div>",
          "  );",
          "}",
          "",
        ].join("\n"),
      },
      {
        file: "src/billing/T.tsx",
        withPrimitive: true,
        a: "<Button />",
        b: "<Icon",
        code: [
          'import { Button } from "../components/Button.js";',
          "",
          "export const T = () => (",
          "\t<section>",
          "\t\t<Button />",
          "\t\t<Icon",
          '\t\t\tname="x"',
          "\t\t/>",
          "\t</section>",
          ");",
          "",
        ].join("\n"),
      },
      {
        file: "src/C.tsx",
        withPrimitive: false,
        a: "<b>",
        b: "<i>",
        code: "const c = <p>Hi <b>a</b> and <i>b</i>!</p>;\n",
      },
      {
        file: "src/D.tsx",
        withPrimitive: false,
        a: "<pre",
        b: "<code",
        code: ["const d = (", "  <div>", "    <pre>{`line one", "  two`}</pre>", "    <code>x</code>", "  </div>", ");", ""].join("\n"),
      },
    ];
    for (const c of cases) {
      const prim = c.withPrimitive ? pickLayoutPrimitive([STACK], "row") : undefined;
      const w = wrapJsxSiblings(c.code, c.file, [at(c.code, c.a), at(c.code, c.b)], { direction: "row", gap: { name: "--space-2", px: 8 }, ...(prim ? { primitive: prim } : {}) });
      expect(w.code).not.toBe(c.code);
      const u = unwrapJsxElement(w.code, c.file, { line: w.line, column: w.column }, { primitives: layoutPrimitiveNames([STACK]) });
      expect(u.code).toBe(c.code);
      expect(u.importRemoved).toBe(c.withPrimitive ? "Stack" : undefined);
      expect(u).toMatchObject(at(c.code, c.a));
    }
  });
});

describe("unwrapElement", () => {
  it("unwraps on disk with a diff, using the catalog's primitive", async () => {
    const root = await mkdtemp(join(tmpdir(), "inspa-unwrap-"));
    try {
      await mkdir(join(root, "src"), { recursive: true });
      const code = ['import { Stack } from "./Stack";', "export const P = () => (", "  <main>", "    <Stack>", "      <p>a</p>", "    </Stack>", "  </main>", ");", ""].join("\n");
      await writeFile(join(root, "src/P.tsx"), code);
      const r = await unwrapElement(root, { src: "src/P.tsx:4:5", catalog: [STACK] });
      expect(r).toMatchObject({ file: "src/P.tsx", src: "src/P.tsx:3:5", tag: "Stack", count: 1, fragment: false, importRemoved: "Stack", before: code });
      expect(await readFile(join(root, "src/P.tsx"), "utf8")).toBe(["export const P = () => (", "  <main>", "    <p>a</p>", "  </main>", ");", ""].join("\n"));
      expect(r.diff.removed).toBeGreaterThan(0);
      await expect(unwrapElement(root, { src: "nope" })).rejects.toMatchObject({ reason: "invalid" });
      await expect(unwrapElement(root, { src: "src/P.tsx:40:1" })).rejects.toMatchObject({ reason: "not-found" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
