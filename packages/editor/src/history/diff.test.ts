import { describe, expect, it } from "vitest";
import { collapseContext, fileChanges, langFor, parseHunks, placeFindings, splitPairs, tokenize } from "./diff.js";

// Ported from editor 1's DiffViewer.test.tsx (#213): the pure helpers behind the diff viewer.
const ctx = (from: number, n: number) => Array.from({ length: n }, (_, i) => ` line ${from + i}`);

describe("diff helpers (#213, #880)", () => {
  it("parseHunks numbers lines and skips no-newline markers", () => {
    const [h] = parseHunks("@@ -5,2 +5,3 @@ fn\n a\n-b\n+c\n+d\n\\ No newline at end of file\n");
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
    const lines = parseHunks(["@@ -1,5 +1,5 @@", ...ctx(1, 4), "-x", "+y"].join("\n"))[0]!.lines;
    expect(collapseContext(lines, 3).map((r) => r.type)).toEqual(["line", "line", "line", "line", "line", "line"]);
    expect(collapseContext(lines, 2).map((r) => r.type)).toEqual(["gap", "line", "line", "line", "line"]);
    // An expanded gap shows its lines.
    expect(collapseContext(lines, 2, new Set([0])).map((r) => r.type)).toEqual(["line", "line", "line", "line", "line", "line"]);
    const long = parseHunks(["@@ -1,19 +1,19 @@", ...ctx(1, 10), "-old", "+new", ...ctx(12, 8)].join("\n"))[0]!.lines;
    const rows = collapseContext(long);
    expect(rows[0]).toMatchObject({ type: "gap", id: 0 });
    expect(rows[0]!.type === "gap" && rows[0]!.lines.length).toBe(7);
    expect(rows.at(-1)).toMatchObject({ type: "gap", id: 1 });
  });

  it("splitPairs pairs removed lines with the added lines after them and pads uneven runs", () => {
    const lines = parseHunks("@@ -1,2 +1,1 @@\n-a\n-b\n+c")[0]!.lines;
    expect(splitPairs(lines).map((p) => [p.left?.text, p.right?.text])).toEqual([
      ["a", "c"],
      ["b", undefined],
    ]);
    const css = parseHunks("@@ -1,3 +1,3 @@\n .card {\n-  padding: 8px;\n+  padding: 13px;\n }")[0]!.lines;
    expect(splitPairs(css).map((p) => [p.left?.oldNo, p.left?.text, p.right?.newNo, p.right?.text])).toEqual([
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

describe("fileChanges (#880)", () => {
  it("splits the host's step change into files with their counts", () => {
    const text = [
      "# src/Card.tsx",
      "diff --git a/src/Card.tsx b/src/Card.tsx",
      "@@ -1,2 +1,2 @@",
      " a",
      "-b",
      "+c",
      "# src/card.css",
      "@@ -3,1 +3,2 @@",
      " .x {",
      "+  gap: 4px;",
    ].join("\n");
    const files = fileChanges(text);
    expect(files.map((f) => [f.file, f.added, f.removed, f.hunks.length])).toEqual([
      ["src/Card.tsx", 1, 1, 1],
      ["src/card.css", 1, 0, 1],
    ]);
    expect(files[1]!.hunks[0]!.lines.at(-1)).toEqual({ kind: "add", text: "  gap: 4px;", newNo: 4 });
  });

  it("is empty when nothing changed, and keeps a diff with no file line", () => {
    expect(fileChanges("")).toEqual([]);
    expect(fileChanges("# src/a.ts\n")).toEqual([]);
    expect(fileChanges("@@ -1 +1 @@\n-a\n+b").map((f) => f.file)).toEqual([""]);
  });
});

describe("placeFindings (#880, editor 1's findings under added lines)", () => {
  const [f] = fileChanges("# ./src/A.tsx\n@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d\n");
  const at = (file: string | undefined, line: number | undefined, message = "m") => ({ message, file, line, blocking: false });

  it("puts a finding on an added line under that line, keyed by its new number", () => {
    const { under, unplaced } = placeFindings(f!, [at("src/A.tsx", 2, "one"), at("src/A.tsx", 2, "two"), at("src/A.tsx", 3)]);
    expect([...under.keys()]).toEqual([2, 3]);
    expect(under.get(2)!.map((x) => x.message)).toEqual(["one", "two"]);
    expect(unplaced).toEqual([]);
  });

  it("keeps the file's findings on lines the step didn't add, or with no line, as unplaced", () => {
    const { under, unplaced } = placeFindings(f!, [at("src/A.tsx", 1, "context line"), at("src/A.tsx", undefined, "no line")]);
    expect(under.size).toBe(0);
    expect(unplaced.map((x) => x.message)).toEqual(["context line", "no line"]);
  });

  it("matches paths with or without ./ and backslashes, and leaves other files' and fileless findings out", () => {
    const { under, unplaced } = placeFindings(f!, [at("src\\A.tsx", 3, "win"), at("src/B.tsx", 3), at(undefined, 3)]);
    expect(under.get(3)!.map((x) => x.message)).toEqual(["win"]);
    expect(unplaced).toEqual([]);
    expect(placeFindings(f!, undefined).under.size).toBe(0);
    expect(placeFindings({ ...f!, file: "" }, [at("", 3)]).under.size).toBe(0);
  });
});
