import { describe, expect, it } from "vitest";
import { aliasOf, editTarget, editTargetLine, newTokenName, pickerHex } from "./model.js";

describe("pickerHex (TK-2 colour picker)", () => {
  it("takes six-digit hex as is, lower case", () => {
    expect(pickerHex("#2F4AC0")).toBe("#2f4ac0");
  });
  it("widens three-digit hex and drops alpha from eight-digit hex", () => {
    expect(pickerHex("#abc")).toBe("#aabbcc");
    expect(pickerHex("#2f4ac080")).toBe("#2f4ac0");
  });
  it("is null for values a native picker cannot hold", () => {
    expect(pickerHex("oklch(0.6 0.2 260)")).toBeNull();
    expect(pickerHex("var(--color-brand-600)")).toBeNull();
    expect(pickerHex("")).toBeNull();
  });
});

describe("aliasOf and newTokenName (TK-2 add and alias)", () => {
  it("reads the token a bare var() points at", () => {
    expect(aliasOf("var(--color-brand-600)")).toBe("--color-brand-600");
    expect(aliasOf(" var( --x ) ")).toBe("--x");
    expect(aliasOf("var(--a, #fff)")).toBeNull();
    expect(aliasOf("#fff")).toBeNull();
  });
  it("makes a custom property from what was typed", () => {
    expect(newTokenName("brand-700")).toBe("--brand-700");
    expect(newTokenName("--color-brand-700")).toBe("--color-brand-700");
    expect(newTokenName("7up")).toBeNull();
    expect(newTokenName("a b")).toBeNull();
    expect(newTokenName("")).toBeNull();
  });
});

describe("editTarget and editTargetLine (TK-2 line 7, 'Edits go to <file>' from TK-4's model)", () => {
  const json = { file: "tokens/tokens.json", mode: "dark", editable: true as const };
  const built = { file: "src/tokens.css", mode: "dark", generatedFrom: "tokens/tokens.json", editable: true as const };
  const refused = {
    file: "src/tokens.css",
    mode: "base",
    editable: { reason: "src/tokens.css is generated (header) and no tokens source defines --shadow-card" },
  };

  it("sends an edit of a built definition to its source", () => {
    expect(editTarget([built, json], "dark")).toEqual({ file: "tokens/tokens.json", generated: "src/tokens.css" });
  });
  it("uses the editable definition's own file for a hand-written token", () => {
    expect(editTarget([{ file: "src/tokens.css", mode: "base", editable: true }], "base")).toEqual({ file: "src/tokens.css" });
  });
  it("says why a token only a built file declares is refused", () => {
    expect(editTarget([refused], "base")).toEqual({ refused: refused.editable.reason });
  });
  it("writes a mode with no definition of its own next to the base one", () => {
    expect(editTarget([{ ...json, mode: "base" }], "dark")).toEqual({ file: "tokens/tokens.json" });
  });
  it("is null when the model has nothing for the token", () => {
    expect(editTarget(undefined, "base")).toBeNull();
    expect(editTarget([], "base")).toBeNull();
  });
  it("reads one file once, names the built file, and splits modes that land in different files", () => {
    const t = { file: "tokens/tokens.json", generated: "src/tokens.css" };
    expect(
      editTargetLine([
        { label: "Light", target: t },
        { label: "Dark", target: t },
      ]),
    ).toBe("Edits go to tokens/tokens.json. src/tokens.css is generated from it.");
    expect(editTargetLine([{ label: "Value", target: { file: "src/app.css" } }])).toBe("Edits go to src/app.css");
    expect(
      editTargetLine([
        { label: "Light", target: { file: "a.css" } },
        { label: "Dark", target: { file: "b.css" } },
      ]),
    ).toBe("Light edits go to a.css · Dark edits go to b.css");
    expect(
      editTargetLine([
        { label: "Value", target: { refused: "no" } },
        { label: "Dark", target: null },
      ]),
    ).toBeNull();
  });
});
