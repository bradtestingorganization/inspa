import { describe, expect, it } from "vitest";
import { parseTokenModel } from "./tokens.js";

describe("parseTokenModel (GET /api/tokens/model, TK-4 #1693, for TK-2's 'Edits go to <file>')", () => {
  it("keeps each token's definitions with where an edit goes, or why it is refused", () => {
    const model = parseTokenModel({
      tokens: [
        {
          name: "--color-brand-500",
          values: { base: "#3b5bdb" },
          definitions: [
            { file: "tokens/tokens.json", line: 4, mode: "base", value: "#3b5bdb", format: "json", editable: true },
            { file: "src/tokens.css", line: 3, mode: "base", value: "#3b5bdb", format: "css", generatedFrom: "tokens/tokens.json", editable: true },
          ],
        },
        { name: "--shadow-card", definitions: [{ file: "src/tokens.css", line: 20, mode: "base", editable: { reason: "src/tokens.css is generated" } }] },
      ],
    });
    expect(model["--color-brand-500"]).toEqual([
      { file: "tokens/tokens.json", mode: "base", editable: true },
      { file: "src/tokens.css", mode: "base", generatedFrom: "tokens/tokens.json", editable: true },
    ]);
    expect(model["--shadow-card"]).toEqual([{ file: "src/tokens.css", mode: "base", editable: { reason: "src/tokens.css is generated" } }]);
  });
  it("drops what it can't read, and refuses a definition whose editable is malformed, naming the file", () => {
    expect(parseTokenModel(null)).toEqual({});
    expect(parseTokenModel({ tokens: "no" })).toEqual({});
    expect(
      parseTokenModel({ tokens: [null, { name: 1 }, { name: "--a", definitions: [{ file: 2 }, { file: "a.css", mode: "base", editable: "yes" }] }] }),
    ).toEqual({
      "--a": [{ file: "a.css", mode: "base", editable: { reason: "a.css can't be edited here." } }],
    });
  });
});
