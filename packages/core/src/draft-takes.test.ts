/** A draft's takes (#138): `inspa/drafts/<name>/A.tsx B.tsx C.tsx` (and flow takes' `D/`), and the pick recorded in intent.md. */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { draftDir, screenDraftFile } from "./design-workspace.js";
import { readIntent, writeIntent, parseIntent } from "./draft-intent.js";
import { recordDraftPick, recordDraftTakes } from "./draft-record.js";
import {
  DraftTakeError,
  MAX_TAKES,
  TAKE_LETTERS,
  draftPick,
  draftTakes,
  freeTakeLetters,
  isTakeLetter,
  nextTakeLetter,
  nextTakeLetters,
  pickTake,
  takeFile,
} from "./draft-takes.js";
import * as core from "./index.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-takes-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeTakes(name: string, ...letters: string[]): void {
  mkdirSync(draftDir(root, name), { recursive: true });
  for (const l of letters) writeFileSync(path.join(root, takeFile(name, l)), `export default function Take${l}() { return null; }\n`);
}

function flowTake(name: string, letter: string): void {
  mkdirSync(path.join(draftDir(root, name), letter, "src"), { recursive: true });
}

describe("takeFile", () => {
  it("names a take's file in its draft folder, root-relative", () => {
    expect(takeFile("welcome", "A")).toBe("inspa/drafts/welcome/A.tsx");
    expect(takeFile("welcome", "C")).toBe("inspa/drafts/welcome/C.tsx");
    expect(takeFile("pricing-v2", "Z")).toBe("inspa/drafts/pricing-v2/Z.tsx");
  });

  it("is + New screen's file for take A", () => {
    expect(takeFile("welcome", "A")).toBe(screenDraftFile("welcome"));
  });

  it("refuses a bad draft name or letter, so the path never leaves the folder", () => {
    for (const bad of ["../x", "Welcome", "a/b", "", "-x"]) expect(() => takeFile(bad, "A")).toThrow(/Not a draft name/);
    for (const bad of ["a", "AA", "", "1", "../A", "Ä", "["]) expect(() => takeFile("welcome", bad)).toThrow(/Not a take letter/);
  });
});

describe("isTakeLetter", () => {
  it("takes one capital letter A to Z", () => {
    expect(TAKE_LETTERS).toHaveLength(26);
    expect(MAX_TAKES).toBe(26);
    for (const l of TAKE_LETTERS) expect(isTakeLetter(l)).toBe(true);
    for (const bad of ["a", "AB", "", " A", "@", "[", 1, undefined, null]) expect(isTakeLetter(bad)).toBe(false);
  });
});

describe("draftTakes", () => {
  it("is empty for a draft with no folder", () => {
    expect(draftTakes(root, "welcome")).toEqual([]);
  });

  it("lists the take files in letter order", () => {
    writeTakes("welcome", "C", "A", "B");
    expect(draftTakes(root, "welcome")).toEqual(["A", "B", "C"]);
  });

  it("counts a flow take's folder (D/, #232) and every letter intent.md lists", () => {
    writeTakes("welcome", "A", "B", "C");
    flowTake("welcome", "D");
    writeIntent(root, "welcome", {
      ...parseIntent(""),
      takes: [
        { letter: "B", summary: "big preview" },
        { letter: "F", summary: "deleted by hand" },
      ],
    });
    expect(draftTakes(root, "welcome")).toEqual(["A", "B", "C", "D", "F"]);
  });

  it("leaves out everything that is not a take: intent.md, shots/, a proposal's component, other files", () => {
    writeTakes("welcome", "A", "B");
    const dir = draftDir(root, "welcome");
    writeFileSync(path.join(dir, "intent.md"), "---\ndraft: welcome\n---\n");
    mkdirSync(path.join(dir, "shots"));
    mkdirSync(path.join(dir, "C.tsx")); // a folder named like a take's file is not one
    mkdirSync(path.join(dir, "ab")); // nor a folder that is not one capital letter
    writeFileSync(path.join(dir, "G"), ""); // nor a file named like a take's folder
    for (const f of ["StatCardDense.tsx", "StatCardDense.json", "a.tsx", "D.ts", "E.jsx", "AB.tsx", "F.tsx.bak"]) writeFileSync(path.join(dir, f), "");
    expect(draftTakes(root, "welcome")).toEqual(["A", "B"]);
  });

  it("refuses a bad draft name", () => {
    expect(() => draftTakes(root, "../x")).toThrow(/Not a draft name/);
  });
});

describe("freeTakeLetters", () => {
  it("gives the first letters none of the taken ones is", () => {
    expect(freeTakeLetters([], 3)).toEqual(["A", "B", "C"]);
    expect(freeTakeLetters(["A", "C"], 2)).toEqual(["B", "D"]);
    expect(freeTakeLetters(new Set(["A"]), 0)).toEqual([]);
  });

  it("refuses when fewer letters are free, or a bad count", () => {
    expect(() => freeTakeLetters([...TAKE_LETTERS], 1)).toThrow(DraftTakeError);
    expect(() => freeTakeLetters([...TAKE_LETTERS].slice(0, 24), 3)).toThrow(/No room for 3 more takes: 2 of 26/);
    for (const bad of [-1, 1.5, Number.NaN]) expect(() => freeTakeLetters([], bad)).toThrow(/Not a take count/);
  });
});

describe("nextTakeLetter", () => {
  it("is A for a draft with no takes yet", () => {
    expect(nextTakeLetter(root, "welcome")).toBe("A");
  });

  it("is the letter after the takes", () => {
    writeTakes("welcome", "A");
    expect(nextTakeLetter(root, "welcome")).toBe("B");
    writeTakes("welcome", "B");
    expect(nextTakeLetter(root, "welcome")).toBe("C");
  });

  it("is the first free letter: a letter nothing names any more is reused", () => {
    writeTakes("welcome", "A", "C");
    expect(nextTakeLetter(root, "welcome")).toBe("B");
  });

  it("never reuses a letter intent.md still lists, or a flow take's folder", () => {
    writeTakes("welcome", "A", "C");
    writeIntent(root, "welcome", { ...parseIntent(""), takes: [{ letter: "B", summary: "deleted by hand, still on record" }] });
    flowTake("welcome", "D");
    expect(nextTakeLetter(root, "welcome")).toBe("E");
  });

  it("refuses when A to Z are all taken", () => {
    writeTakes("welcome", ...TAKE_LETTERS.slice(0, 25));
    expect(nextTakeLetter(root, "welcome")).toBe("Z");
    writeTakes("welcome", "Z");
    expect(() => nextTakeLetter(root, "welcome")).toThrow(DraftTakeError);
    try {
      nextTakeLetter(root, "welcome");
    } catch (e) {
      expect((e as DraftTakeError).code).toBe("full");
      expect((e as Error).message).toMatch(/^Draft welcome: No room for 1 more take: 0 of 26/);
    }
  });
});

describe("nextTakeLetters", () => {
  it("gives the letters for more takes: x3 on a one-take draft is B and C", () => {
    writeTakes("welcome", "A");
    expect(nextTakeLetters(root, "welcome", 2)).toEqual(["B", "C"]);
    expect(nextTakeLetters(root, "welcome", 0)).toEqual([]);
  });

  it("starts at A on a new draft", () => {
    expect(nextTakeLetters(root, "welcome", 3)).toEqual(["A", "B", "C"]);
  });

  it("goes past a flow take's folder: A.tsx plus D/ gives B, C, E", () => {
    writeTakes("welcome", "A");
    flowTake("welcome", "D");
    expect(nextTakeLetters(root, "welcome", 3)).toEqual(["B", "C", "E"]);
  });

  it("refuses up front when fewer letters are free", () => {
    writeTakes("welcome", ...TAKE_LETTERS.slice(0, 24));
    expect(nextTakeLetters(root, "welcome", 2)).toEqual(["Y", "Z"]);
    expect(() => nextTakeLetters(root, "welcome", 3)).toThrow(/No room for 3 more takes/);
    expect(() => nextTakeLetters(root, "welcome", 27)).toThrow(DraftTakeError);
  });

  it("refuses a count that is not a whole number of takes", () => {
    for (const bad of [-1, 1.5, Number.NaN]) expect(() => nextTakeLetters(root, "welcome", bad)).toThrow(/Not a take count/);
  });
});

describe("pickTake and draftPick", () => {
  it("records the pick through recordDraftPick: the others are kept and marked rejected", () => {
    writeTakes("welcome", "A", "B", "C");
    expect(draftPick(root, "welcome")).toBeUndefined();
    const record = pickTake(root, "welcome", "B");
    expect(record.status).toBe("picked B");
    expect(draftPick(root, "welcome")).toBe("B");
    const text = readFileSync(path.join(draftDir(root, "welcome"), "intent.md"), "utf8");
    expect(text).toMatch(/^status: picked B$/m);
    expect(text).toMatch(/^draft: welcome$/m);
    // Every take on disk gets a line, as in the master doc's three-line Takes.
    expect(readIntent(root, "welcome")!.takes.map((t) => [t.letter, t.note])).toEqual([
      ["A", "rejected"],
      ["B", "picked"],
      ["C", "rejected"],
    ]);
    expect(readdirSync(draftDir(root, "welcome")).sort()).toEqual(["A.tsx", "B.tsx", "C.tsx", "intent.md"]);
  });

  it("writes the same record recordDraftPick writes, reasons and all", () => {
    writeTakes("welcome", "A", "B", "C");
    const twin = mkdtempSync(path.join(tmpdir(), "inspa-takes-twin-"));
    try {
      const reasons = { why: "3 votes\n to 1", rejected: { A: "too busy", C: "weak on phone" } };
      recordDraftTakes(twin, "welcome", ["A", "B", "C"].map((letter) => ({ letter, summary: "" })));
      const expected = recordDraftPick(twin, "welcome", "B", reasons);
      const got = pickTake(root, "welcome", "B", reasons);
      expect(got.source).toBe(expected.source);
      expect(got.takes.map((t) => t.note)).toEqual(["rejected: too busy", "picked, 3 votes to 1", "rejected: weak on phone"]);
    } finally {
      rmSync(twin, { recursive: true, force: true });
    }
  });

  it("moves the pick: the earlier take loses its picked note", () => {
    writeTakes("welcome", "A", "B");
    pickTake(root, "welcome", "A", { why: "calmer" });
    expect(readIntent(root, "welcome")!.takes.find((t) => t.letter === "A")!.note).toBe("picked, calmer");
    pickTake(root, "welcome", "B");
    const record = readIntent(root, "welcome")!;
    expect(record.status).toBe("picked B");
    expect(record.takes.find((t) => t.letter === "B")!.note).toBe("picked");
    expect(record.takes.find((t) => t.letter === "A")!.note ?? "").not.toMatch(/^picked/);
  });

  it("keeps what a hand-written intent.md already says, and takes rejection reasons", () => {
    writeTakes("welcome", "A", "B", "C");
    writeIntent(root, "welcome", {
      ...parseIntent(""),
      asked: "First screen after sign-up.",
      takes: [
        { letter: "A", summary: "stat-first, two cards" },
        { letter: "B", summary: "big preview, one button" },
        { letter: "C", summary: "split layout", note: "ours: keep for tablet" },
      ],
    });
    pickTake(root, "welcome", "B", { why: "3 votes to 1", rejected: { A: "too busy" } });
    const record = readIntent(root, "welcome")!;
    expect(record.asked).toBe("First screen after sign-up.");
    expect(record.takes.map((t) => [t.letter, t.summary, t.note])).toEqual([
      ["A", "stat-first, two cards", "rejected: too busy"],
      ["B", "big preview, one button", "picked, 3 votes to 1"],
      ["C", "split layout", "ours: keep for tablet"],
    ]);
  });

  it("picks a flow take's folder too", () => {
    writeTakes("welcome", "A");
    flowTake("welcome", "B");
    expect(pickTake(root, "welcome", "B").status).toBe("picked B");
    expect(readIntent(root, "welcome")!.takes.map((t) => [t.letter, t.note])).toEqual([
      ["A", "rejected"],
      ["B", "picked"],
    ]);
  });

  it("refuses a take the draft does not have on disk, and writes nothing", () => {
    writeTakes("welcome", "A");
    expect(() => pickTake(root, "welcome", "B")).toThrow(DraftTakeError);
    expect(() => pickTake(root, "welcome", "B")).toThrow(/no take B/);
    expect(() => pickTake(root, "welcome", "b")).toThrow(/Not a take letter/);
    expect(() => pickTake(root, "nope", "A")).toThrow(DraftTakeError);
    expect(readIntent(root, "welcome")).toBeUndefined();
    // A letter intent.md lists but whose files are gone cannot be picked either.
    writeIntent(root, "welcome", { ...parseIntent(""), takes: [{ letter: "C", summary: "gone" }] });
    const before = readFileSync(path.join(draftDir(root, "welcome"), "intent.md"), "utf8");
    expect(() => pickTake(root, "welcome", "C")).toThrow(/no take C/);
    expect(readFileSync(path.join(draftDir(root, "welcome"), "intent.md"), "utf8")).toBe(before);
  });
});

describe("public exports", () => {
  it("are on @inspa/core", () => {
    for (const fn of [takeFile, draftTakes, freeTakeLetters, nextTakeLetter, nextTakeLetters, pickTake, draftPick, isTakeLetter]) {
      expect((core as Record<string, unknown>)[fn.name]).toBe(fn);
    }
    expect(core.DraftTakeError).toBe(DraftTakeError);
  });
});
