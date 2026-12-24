import { describe, expect, it } from "vitest";
import { langFor, parseHunks, tokenize } from "./diff.js";

// Ported from editor 1's DiffViewer.test.tsx (#213): the pure helpers behind the diff viewer.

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
