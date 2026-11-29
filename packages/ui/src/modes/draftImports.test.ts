import { describe, expect, it } from "vitest";
import { draftImportNotice, draftImportText, readDraftImports } from "./draftImports.js";
import { draftImportNotice as fromIndex } from "./index.js";

// The shape cli `draftImportWarning` answers (packages/cli/src/prototypes.ts), as a Make component reply carries it.
const OUTSIDE_LINE =
  "inspa/drafts/pricing/A.tsx:1 left-pad (draft-imports-outside: a draft imports only what the app could: its own files and declared packages)";
const APP_LINE = "src/App.tsx:3 ../inspa/drafts/pricing/A (app-imports-draft: the app never imports a draft)";
const SENTENCE = "This draft uses something the app doesn't have, and the app uses this draft directly.";
const reply = {
  findings: [
    { file: "inspa/drafts/pricing/A.tsx", line: 1, specifier: "left-pad", rule: "draft-imports-outside" },
    { file: "src/App.tsx", line: 3, specifier: "../inspa/drafts/pricing/A", rule: "app-imports-draft" },
  ],
  lines: [OUTSIDE_LINE, APP_LINE],
  sentence: SENTENCE,
};

describe("draftImportNotice (#392): the draft import warning at each depth", () => {
  it("Pro shows the sentence and each finding's file, line, specifier and rule", () => {
    expect(draftImportNotice(reply, "pro")).toEqual({ sentence: SENTENCE, lines: [OUTSIDE_LINE, APP_LINE] });
  });

  it("Simple shows the plain sentence only: no path, no file name, no line", () => {
    const notice = draftImportNotice(reply, "simple");
    expect(notice).toEqual({ sentence: SENTENCE, lines: [] });
    const shown = JSON.stringify(notice);
    expect(shown).not.toMatch(/inspa\/drafts|src\/|\.tsx|:\d/);
  });

  it("a clean draft (no draftImports) gives nothing at either depth, so the step gets no extra text", () => {
    for (const depth of ["simple", "pro"] as const) {
      expect(draftImportNotice(undefined, depth)).toBeUndefined();
      expect(draftImportText(undefined, depth, "Proposed <InfoCard> in Scratch.")).toBeUndefined();
    }
  });

  it("is exported from the modes barrel", () => {
    expect(fromIndex).toBe(draftImportNotice);
  });
});

describe("readDraftImports: the raw reply field, checked", () => {
  it("drops malformed values instead of throwing", () => {
    for (const raw of [null, 0, "oops", [], {}, { lines: [OUTSIDE_LINE] }, { sentence: 3, lines: [] }, { sentence: "   ", lines: [OUTSIDE_LINE] }]) {
      expect(readDraftImports(raw)).toBeUndefined();
    }
  });

  it("keeps only the string lines, and a sentence without lines", () => {
    expect(readDraftImports({ sentence: ` ${SENTENCE} `, lines: [OUTSIDE_LINE, 7, "", null] })).toEqual({ sentence: SENTENCE, lines: [OUTSIDE_LINE] });
    expect(readDraftImports({ sentence: SENTENCE })).toEqual({ sentence: SENTENCE, lines: [] });
  });
});

describe("draftImportText: the notice as step summary text", () => {
  it("Simple is the sentence; Pro is the sentence then one finding per line", () => {
    expect(draftImportText(reply, "simple")).toBe(SENTENCE);
    expect(draftImportText(reply, "pro")).toBe([SENTENCE, OUTSIDE_LINE, APP_LINE].join("\n"));
  });

  it("does not repeat the sentence when the summary already ends with it (the server's Make component summary)", () => {
    const summary = `Proposed <PricingCard> in inspa/drafts/pricing. ${SENTENCE}`;
    expect(draftImportText(reply, "simple", summary)).toBeUndefined();
    expect(draftImportText(reply, "pro", summary)).toBe([OUTSIDE_LINE, APP_LINE].join("\n"));
  });
});
