import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  layoutFromRects,
  nearestSpaceToken,
  pickLayoutPrimitive,
  wrapElements,
  WrapError,
  wrapJsxSiblings,
  wrapStepPrompt,
  type PrimitiveCandidate,
} from "./wrap.js";

const GAP = { name: "--space-2", px: 8 };

/** 1-based line/column of the first `needle` in `code`. */
function at(code: string, needle: string, from = 0): { line: number; column: number } {
  const i = code.indexOf(needle, from);
  if (i < 0) throw new Error(`no ${needle}`);
  const before = code.slice(0, i);
  return { line: before.split("\n").length, column: i - (before.lastIndexOf("\n") + 1) + 1 };
}

describe("wrapJsxSiblings", () => {
  it("wraps siblings on their own lines in a flex div with a gap token, indented one level", () => {
    const code = [
      "export function A() {",
      "  return (",
      "    <div>",
      '      <Button variant="secondary">Export</Button>',
      "      <Button>New invoice</Button>",
      "    </div>",
      "  );",
      "}",
      "",
    ].join("\n");
    const r = wrapJsxSiblings(code, "src/A.tsx", [at(code, "<Button>"), at(code, "<Button variant")], { direction: "row", gap: GAP });
    expect(r.code).toBe(
      [
        "export function A() {",
        "  return (",
        "    <div>",
        '      <div style={{ display: "flex", flexDirection: "row", gap: "var(--space-2)" }}>',
        '        <Button variant="secondary">Export</Button>',
        "        <Button>New invoice</Button>",
        "      </div>",
        "    </div>",
        "  );",
        "}",
        "",
      ].join("\n"),
    );
    expect(r).toMatchObject({ line: 4, column: 7, tag: "div", count: 2 });
  });

  it("wraps siblings inside a fragment, self-closing ones and comments between them", () => {
    const code = ["const x = (", "  <>", "    <Icon />", "    {/* the label */}", "    <Label text=\"a\" />", "  </>", ");", ""].join("\n");
    const r = wrapJsxSiblings(code, "src/X.tsx", [at(code, "<Icon"), at(code, "<Label")], { direction: "column" });
    expect(r.code).toBe(
      [
        "const x = (",
        "  <>",
        '    <div style={{ display: "flex", flexDirection: "column" }}>',
        "      <Icon />",
        "      {/* the label */}",
        '      <Label text="a" />',
        "    </div>",
        "  </>",
        ");",
        "",
      ].join("\n"),
    );
  });

  it("keeps the text between siblings inside the container, inline when they share a line", () => {
    const code = "const x = <p>Hi <b>a</b> or <i>b</i>!</p>;\n";
    const r = wrapJsxSiblings(code, "src/X.tsx", [at(code, "<b>"), at(code, "<i>")], { direction: "row", gap: { px: 6 } });
    expect(r.code).toBe('const x = <p>Hi <div style={{ display: "flex", flexDirection: "row", gap: "6px" }}><b>a</b> or <i>b</i></div>!</p>;\n');
    expect(r).toMatchObject({ line: 1, column: 17 });
  });

  it("keeps mixed indentation: tabs stay tabs, and multi-line template literals are not re-indented", () => {
    const code = ["const x = (", "\t<div>", "\t\t<A />", "\t\t<B title={`one", "two`} />", "\t</div>", ");", ""].join("\n");
    const r = wrapJsxSiblings(code, "src/X.jsx", [at(code, "<A"), at(code, "<B")], { direction: "column" });
    expect(r.code).toBe(
      [
        "const x = (",
        "\t<div>",
        '\t\t<div style={{ display: "flex", flexDirection: "column" }}>',
        "\t\t\t<A />",
        "\t\t\t<B title={`one",
        "two`} />",
        "\t\t</div>",
        "\t</div>",
        ");",
        "",
      ].join("\n"),
    );
  });

  it("uses the repo's primitive and imports it, matching the file's import style", () => {
    const code = ['import { Button } from "../components/Button.js";', "", "export const A = () => (", "  <nav>", "    <Button />", "    <Button />", "  </nav>", ");", ""].join("\n");
    const prim = pickLayoutPrimitive(
      [{ name: "Stack", file: "src/components/Stack.tsx", props: [{ name: "direction", type: '"row" | "column"', values: ["row", "column"] }, { name: "gap", type: "string" }] }],
      "row",
    );
    const r = wrapJsxSiblings(code, "src/billing/A.tsx", [at(code, "<Button />"), at(code, "<Button />", code.indexOf("<Button />") + 1)], { direction: "row", gap: GAP, primitive: prim! });
    expect(r.code).toBe(
      [
        'import { Button } from "../components/Button.js";',
        'import { Stack } from "../components/Stack.js";',
        "",
        "export const A = () => (",
        "  <nav>",
        '    <Stack direction="row" gap="var(--space-2)">',
        "      <Button />",
        "      <Button />",
        "    </Stack>",
        "  </nav>",
        ");",
        "",
      ].join("\n"),
    );
    expect(r).toMatchObject({ line: 6, column: 5, tag: "Stack" });
  });

  it("refuses non-siblings, a gap with another element, too few, and a missing element", () => {
    const code = ["const x = (", "  <div>", "    <a />", "    <span><b /></span>", "    <c />", "  </div>", ");", ""].join("\n");
    const err = (locs: Array<{ line: number; column: number }>) => {
      try {
        wrapJsxSiblings(code, "src/X.tsx", locs, { direction: "row" });
      } catch (e) {
        return (e as WrapError).reason;
      }
      return "none";
    };
    expect(err([at(code, "<a"), at(code, "<b")])).toBe("not-siblings");
    expect(err([at(code, "<a"), at(code, "<c")])).toBe("not-adjacent");
    expect(err([at(code, "<a"), at(code, "<a")])).toBe("too-few");
    expect(err([at(code, "<a"), { line: 1, column: 1 }])).toBe("not-found");
    expect(err([at(code, "<a"), at(code, "<span"), at(code, "<c")])).toBe("none");
  });
});

describe("primitive detection", () => {
  const c = (name: string, props: PrimitiveCandidate["props"] = []): PrimitiveCandidate => ({ name, file: `src/ui/${name}.tsx`, props });
  it("prefers Stack, then Flex, HStack/VStack, then a flex Box; none gives undefined", () => {
    expect(pickLayoutPrimitive([c("Button"), c("Card")], "row")).toBeUndefined();
    expect(pickLayoutPrimitive([c("Box")], "row")).toBeUndefined(); // no flex props
    expect(pickLayoutPrimitive([c("Box", [{ name: "display", type: "string" }, { name: "flexDirection", type: "string" }])], "row")).toMatchObject({
      name: "Box",
      attrs: ['display="flex"', 'flexDirection="row"'],
    });
    expect(pickLayoutPrimitive([c("HStack"), c("VStack")], "column")).toMatchObject({ name: "VStack", kind: "hvstack" });
    expect(pickLayoutPrimitive([c("Flex", [{ name: "direction", type: "string" }]), c("HStack")], "row")).toMatchObject({ name: "Flex", attrs: ['direction="row"'] });
    // A Stack without a direction prop is vertical only: a row falls through to HStack.
    expect(pickLayoutPrimitive([c("Stack", [{ name: "gap", type: "number" }]), c("HStack")], "row")).toMatchObject({ name: "HStack" });
    expect(pickLayoutPrimitive([c("Stack", [{ name: "gap", type: "number" }])], "column")).toMatchObject({ name: "Stack", attrs: [] });
    expect(pickLayoutPrimitive([c("Stack", [{ name: "direction", type: "", values: ["horizontal", "vertical"] }])], "row")!.attrs).toEqual(['direction="horizontal"']);
  });

  it("writes the gap in the primitive's own form", () => {
    const code = "const x = <div><A /><B /></div>;\n";
    const wrap = (gap: PrimitiveCandidate["props"][number]) =>
      wrapJsxSiblings(code, "src/X.tsx", [at(code, "<A"), at(code, "<B")], {
        direction: "column",
        gap: GAP,
        primitive: pickLayoutPrimitive([c("Stack", [gap])], "column")!,
      }).code.split("\n")[1];
    expect(wrap({ name: "gap", type: "number" })).toContain("<Stack gap={8}>");
    expect(wrap({ name: "gap", type: '"1" | "2" | "3"', values: ["1", "2", "3"] })).toContain('<Stack gap="2">');
    expect(wrap({ name: "spacing", type: "1 | 2 | 3", values: ["1", "2", "3"] })).toContain("<Stack spacing={2}>");
    expect(wrap({ name: "gap", type: "string" })).toContain('<Stack gap="var(--space-2)">');
  });
});

describe("layout and tokens", () => {
  it("reads row vs column and the gap from rects", () => {
    expect(layoutFromRects([{ x: 0, y: 0, width: 80, height: 32 }, { x: 88, y: 0, width: 100, height: 32 }])).toEqual({ direction: "row", gap: 8 });
    expect(layoutFromRects([{ x: 0, y: 0, width: 200, height: 20 }, { x: 0, y: 32, width: 200, height: 20 }, { x: 0, y: 70, width: 200, height: 20 }])).toEqual({
      direction: "column",
      gap: 15,
    });
  });
  it("snaps to the nearest spacing token", () => {
    const tokens = [
      { name: "--color-accent", value: "#00f" },
      { name: "--space-1", value: "4px" },
      { name: "--space-2", value: "8px" },
      { name: "--space-3", value: "0.75rem" },
    ];
    expect(nearestSpaceToken(tokens, 9)).toEqual({ name: "--space-2", px: 8 });
    expect(nearestSpaceToken(tokens, 11)).toEqual({ name: "--space-3", px: 12 });
    expect(nearestSpaceToken(tokens, 6)).toEqual({ name: "--space-1", px: 4 });
    expect(nearestSpaceToken([{ name: "--color", value: "1px" }], 6)).toBeUndefined();
  });
  it("labels the step", () => {
    expect(wrapStepPrompt(2, "Stack")).toBe("Wrap 2 elements in <Stack>");
  });
});

describe("wrapElements", () => {
  it("edits the file on disk and refuses elements from different files", async () => {
    const root = await mkdtemp(join(tmpdir(), "inspa-wrap-"));
    try {
      await mkdir(join(root, "src"));
      const code = "export const A = () => (\n  <div>\n    <a>x</a>\n    <b>y</b>\n  </div>\n);\n";
      await writeFile(join(root, "src/A.tsx"), code);
      await expect(wrapElements(root, { srcs: ["src/A.tsx:3:5", "src/B.tsx:4:5"] })).rejects.toMatchObject({ reason: "different-files" });
      const r = await wrapElements(root, {
        srcs: ["src/A.tsx:3:5", "src/A.tsx:4:5"],
        rects: [{ x: 0, y: 0, width: 10, height: 10 }, { x: 22, y: 0, width: 10, height: 10 }],
        tokens: [{ name: "--space-3", value: "12px" }],
      });
      expect(r).toMatchObject({ file: "src/A.tsx", src: "src/A.tsx:3:5", tag: "div", count: 2, direction: "row", gap: "--space-3" });
      expect(await readFile(join(root, "src/A.tsx"), "utf8")).toContain('<div style={{ display: "flex", flexDirection: "row", gap: "var(--space-3)" }}>');
      expect(r.diff.added).toBeGreaterThan(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
