import { describe, expect, it } from "vitest";
import {
  collapseContext,
  langFor,
  parseHunks,
  splitPairs,
  tokenize,
} from "./diff.js";

// Ported from editor 1's DiffViewer.test.tsx (#213): the pure helpers behind the diff viewer.
const ctx = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => ` line ${from + i}`);

describe("diff helpers (#213, #880)", () => {
  it("parseHunks numbers lines and skips no-newline markers", () => {
    const [h] = parseHunks(
      "@@ -5,2 +5,3 @@ fn\n a\n-b\n+c\n+d\n\\ No newline at end of file\n",
    );
    expect(h!.header).toBe("@@ -5,2 +5,3 @@ fn");
    expect(h!.lines).toEqual([
      { kind: "ctx", text: "a", oldNo: 5, newNo: 5 },
      { kind: "del", text: "b", oldNo: 6 },
      { kind: "add", text: "c", newNo: 6 },
      { kind: "add", text: "d", newNo: 7 },
    ]);
    expect(parseHunks("")).toEqual([]);
  });

  it("collapseContext folds long unchanged runs and keeps a single hidden line inline", () => {
    const lines = parseHunks(
      ["@@ -1,5 +1,5 @@", ...ctx(1, 4), "-x", "+y"].join("\n"),
    )[0]!.lines;
    expect(collapseContext(lines, 3).map((r) => r.type)).toEqual([
      "line",
      "line",
      "line",
      "line",
      "line",
      "line",
    ]);
    expect(collapseContext(lines, 2).map((r) => r.type)).toEqual([
      "gap",
      "line",
      "line",
      "line",
      "line",
    ]);
    // An expanded gap shows its lines.
    expect(collapseContext(lines, 2, new Set([0])).map((r) => r.type)).toEqual([
      "line",
      "line",
      "line",
      "line",
      "line",
      "line",
    ]);
    const long = parseHunks(
      ["@@ -1,19 +1,19 @@", ...ctx(1, 10), "-old", "+new", ...ctx(12, 8)].join(
        "\n",
      ),
    )[0]!.lines;
    const rows = collapseContext(long);
    expect(rows[0]).toMatchObject({ type: "gap", id: 0 });
    expect(rows[0]!.type === "gap" && rows[0]!.lines.length).toBe(7);
    expect(rows.at(-1)).toMatchObject({ type: "gap", id: 1 });
  });

  it("splitPairs pairs removed lines with the added lines after them and pads uneven runs", () => {
    const lines = parseHunks("@@ -1,2 +1,1 @@\n-a\n-b\n+c")[0]!.lines;
    expect(splitPairs(lines).map((p) => [p.left?.text, p.right?.text])).toEqual(
      [
        ["a", "c"],
        ["b", undefined],
      ],
    );
    const css = parseHunks(
      "@@ -1,3 +1,3 @@\n .card {\n-  padding: 8px;\n+  padding: 13px;\n }",
    )[0]!.lines;
    expect(
      splitPairs(css).map((p) => [
        p.left?.oldNo,
        p.left?.text,
        p.right?.newNo,
        p.right?.text,
      ]),
    ).toEqual([
      [1, ".card {", 1, ".card {"],
      [2, "  padding: 8px;", 2, "  padding: 13px;"],
      [3, "}", 3, "}"],
    ]);
  });

  it("tokenize round-trips every language and classifies the basics", () => {
    const samples: Array<[string, Parameters<typeof tokenize>[1]]> = [
      ['import { x } from "./y"; // hi', "ts"],
      ["  <Button variant='primary' onClick={() => go(1)}>Save</Button>", "ts"],
      ["  color: var(--ip-text); padding: 4px 1.5rem; /* c */", "css"],
      ['  "name": "inspa", "n": -1.5, "ok": true', "json"],
      ["anything", null],
    ];
    for (const [line, lang] of samples)
      expect(
        tokenize(line, lang)
          .map((t) => t.text)
          .join(""),
      ).toBe(line);
    const kinds = (line: string, lang: Parameters<typeof tokenize>[1]) =>
      Object.fromEntries(
        tokenize(line, lang)
          .filter((t) => t.kind !== "text" && t.kind !== "punct")
          .map((t) => [t.text.trim(), t.kind]),
      );
    expect(kinds('import { x } from "./y"; // hi', "ts")).toMatchObject({
      import: "keyword",
      from: "keyword",
      '"./y"': "string",
      "// hi": "comment",
    });
    expect(kinds("  padding: 4px #fff;", "css")).toMatchObject({
      padding: "prop",
      "4px": "number",
      "#fff": "number",
    });
    expect(kinds('"n": 2, "ok": null', "json")).toMatchObject({
      '"n"': "prop",
      "2": "number",
      null: "keyword",
    });
    expect(langFor("a/b.TSX")).toBe("ts");
    expect(langFor("x.scss")).toBe("css");
    expect(langFor("p.json")).toBe("json");
    expect(langFor("README")).toBeNull();
  });
});
