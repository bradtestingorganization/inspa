/** A draft's takes (#138): `inspa/drafts/<name>/A.tsx B.tsx C.tsx`, and the pick recorded in intent.md. */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { draftDir, screenDraftFile } from "./design-workspace.js";
import { readIntent, writeIntent, parseIntent } from "./draft-intent.js";
import {
  DraftTakeError,
  MAX_TAKES,
  TAKE_LETTERS,
  draftPick,
  draftTakes,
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

  it("leaves out everything that is not a take: intent.md, shots/, a proposal's component, other files", () => {
    writeTakes("welcome", "A", "B");
    const dir = draftDir(root, "welcome");
    writeFileSync(path.join(dir, "intent.md"), "---\ndraft: welcome\n---\n");
    mkdirSync(path.join(dir, "shots"));
    mkdirSync(path.join(dir, "C.tsx")); // a folder named like a take is not one
    for (const f of ["StatCardDense.tsx", "StatCardDense.json", "a.tsx", "D.ts", "E.jsx", "AB.tsx", "F.tsx.bak"]) writeFileSync(path.join(dir, f), "");
    expect(draftTakes(root, "welcome")).toEqual(["A", "B"]);
  });

  it("refuses a bad draft name", () => {
    expect(() => draftTakes(root, "../x")).toThrow(/Not a draft name/);
  });
});

describe("nextTakeLetter", () => {
  it("is A for a draft with no takes yet", () => {
    expect(nextTakeLetter(root, "welcome")).toBe("A");
  });

  it("is the letter after the last take", () => {
    writeTakes("welcome", "A");
    expect(nextTakeLetter(root, "welcome")).toBe("B");
    writeTakes("welcome", "B");
    expect(nextTakeLetter(root, "welcome")).toBe("C");
  });

  it("never reuses a letter: a take deleted by hand leaves its gap", () => {
    writeTakes("welcome", "A", "C");
    expect(nextTakeLetter(root, "welcome")).toBe("D");
  });

  it("refuses past Z", () => {
    writeTakes("welcome", "A", "Y");
    expect(nextTakeLetter(root, "welcome")).toBe("Z");
    writeTakes("welcome", "Z");
    expect(() => nextTakeLetter(root, "welcome")).toThrow(DraftTakeError);
    try {
      nextTakeLetter(root, "welcome");
    } catch (e) {
      expect((e as DraftTakeError).code).toBe("full");
      expect((e as Error).message).toMatch(/take Z/);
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

  it("refuses up front when the takes would go past Z", () => {
    writeTakes("welcome", "A", "X");
    expect(nextTakeLetters(root, "welcome", 2)).toEqual(["Y", "Z"]);
    expect(() => nextTakeLetters(root, "welcome", 3)).toThrow(/room for 2 more/);
    expect(() => nextTakeLetters(root, "welcome", 27)).toThrow(DraftTakeError);
  });

  it("refuses a count that is not a whole number of takes", () => {
    for (const bad of [-1, 1.5, Number.NaN]) expect(() => nextTakeLetters(root, "welcome", bad)).toThrow(/Not a take count/);
  });
});

describe("pickTake and draftPick", () => {
  it("records the pick in intent.md and keeps every take's file", () => {
    writeTakes("welcome", "A", "B", "C");
    expect(draftPick(root, "welcome")).toBeUndefined();
    const record = pickTake(root, "welcome", "B");
    expect(record.status).toBe("picked B");
    expect(draftPick(root, "welcome")).toBe("B");
    const text = readFileSync(path.join(draftDir(root, "welcome"), "intent.md"), "utf8");
    expect(text).toMatch(/^status: picked B$/m);
    expect(text).toMatch(/^draft: welcome$/m);
    expect(text).toMatch(/^## Takes\nB\s+# picked\n/m);
    expect(readdirSync(draftDir(root, "welcome")).sort()).toEqual(["A.tsx", "B.tsx", "C.tsx", "intent.md"]);
  });

  it("moves the pick: the earlier take loses its picked note", () => {
    writeTakes("welcome", "A", "B");
    pickTake(root, "welcome", "A", "calmer");
    expect(readIntent(root, "welcome")!.takes.find((t) => t.letter === "A")!.note).toBe("picked, calmer");
    pickTake(root, "welcome", "B");
    const record = readIntent(root, "welcome")!;
    expect(record.status).toBe("picked B");
    expect(record.takes.find((t) => t.letter === "A")!.note).toBeUndefined();
    expect(record.takes.find((t) => t.letter === "B")!.note).toBe("picked");
  });

  it("keeps what a hand-written intent.md already says", () => {
    writeTakes("welcome", "A", "B", "C");
    writeIntent(root, "welcome", {
      ...parseIntent(""),
      asked: "First screen after sign-up.",
      takes: [
        { letter: "A", summary: "stat-first, two cards" },
        { letter: "B", summary: "big preview, one button" },
        { letter: "C", summary: "split layout" },
      ],
    });
    pickTake(root, "welcome", "B", "3 votes to 1");
    const record = readIntent(root, "welcome")!;
    expect(record.asked).toBe("First screen after sign-up.");
    expect(record.takes.map((t) => [t.letter, t.summary, t.note])).toEqual([
      ["A", "stat-first, two cards", undefined],
      ["B", "big preview, one button", "picked, 3 votes to 1"],
      ["C", "split layout", undefined],
    ]);
  });

  it("refuses a take the draft does not have, and writes nothing", () => {
    writeTakes("welcome", "A");
    expect(() => pickTake(root, "welcome", "B")).toThrow(DraftTakeError);
    expect(() => pickTake(root, "welcome", "B")).toThrow(/no take B/);
    expect(() => pickTake(root, "welcome", "b")).toThrow(/Not a take letter/);
    expect(() => pickTake(root, "nope", "A")).toThrow(DraftTakeError);
    expect(readIntent(root, "welcome")).toBeUndefined();
  });
});

describe("public exports", () => {
  it("are on @inspa/core", () => {
    for (const fn of [takeFile, draftTakes, nextTakeLetter, nextTakeLetters, pickTake, draftPick, isTakeLetter]) {
      expect((core as Record<string, unknown>)[fn.name]).toBe(fn);
    }
    expect(core.DraftTakeError).toBe(DraftTakeError);
  });
});
