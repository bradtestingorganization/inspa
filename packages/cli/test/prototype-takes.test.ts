/**
 * More takes and the pick on a screen draft (#138, master doc › Decisions › "Defaults": one result
 * by default, ×3 a tap away): the cli write path's letters, refusals, routes, prompts, and the pick.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TAKE_LETTERS } from "@inspa/core";
import {
  MORE_TAKES,
  moreTakeLetters,
  pickPrototypeTake,
  pickTakeRefusal,
  prototypeFile,
  prototypeTakeFile,
  prototypeTakePrompt,
  prototypeTakeRoute,
  prototypeTakes,
  recordPrototypeAsk,
  TAKES_FULL_MESSAGE,
} from "../src/prototypes.js";
import { pickReasons } from "../src/proposals-api.js";

let root: string;
const draft = (slug: string) => path.join(root, "inspa", "drafts", slug);
const writeTake = (slug: string, letter: string) => {
  mkdirSync(draft(slug), { recursive: true });
  writeFileSync(path.join(draft(slug), `${letter}.tsx`), `export default function Take${letter}() { return <main>${letter}</main>; }\n`);
};
const intent = (slug: string) => readFileSync(path.join(draft(slug), "intent.md"), "utf8");

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-takes-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("one take by default", () => {
  it("a new screen's ask records take A only, and its draft holds only A.tsx", () => {
    writeTake("welcome", "A");
    recordPrototypeAsk(root, "welcome", { prompt: "A welcome screen", by: "Maya" });
    expect(readdirSync(draft("welcome")).sort()).toEqual(["A.tsx", "intent.md"]);
    expect(prototypeTakes(root, "welcome")).toEqual(["A"]);
    expect(intent("welcome")).toMatch(/^A\b/m);
    expect(intent("welcome")).not.toMatch(/^B\b/m);
    expect(prototypeTakeFile("welcome", "A")).toBe(prototypeFile("welcome"));
  });
});

describe("×3 adds B and C beside A", () => {
  it("gives the next two letters on a one-take draft, then the two after", () => {
    writeTake("welcome", "A");
    expect(MORE_TAKES).toBe(2);
    expect(moreTakeLetters(root, "welcome")).toEqual(["B", "C"]);
    for (const l of ["B", "C"]) writeTake("welcome", l);
    recordPrototypeAsk(root, "welcome", { prompt: "A welcome screen", takes: ["B", "C"] });
    expect(readdirSync(draft("welcome")).sort()).toEqual(["A.tsx", "B.tsx", "C.tsx", "intent.md"]);
    expect(prototypeTakes(root, "welcome")).toEqual(["A", "B", "C"]);
    expect(intent("welcome")).toMatch(/^B\b/m);
    expect(intent("welcome")).toMatch(/^C\b/m);
    expect(moreTakeLetters(root, "welcome")).toEqual(["D", "E"]);
  });

  it("each take is its own file in the same folder, served at ?take=<letter> (A at the plain route)", () => {
    expect(prototypeTakeFile("welcome", "B")).toBe("inspa/drafts/welcome/B.tsx");
    expect(prototypeTakeRoute("welcome", "A")).toBe("/__inspa/proto/welcome");
    expect(prototypeTakeRoute("welcome", "C")).toBe("/__inspa/proto/welcome?take=C");
    expect(() => prototypeTakeFile("welcome", "b")).toThrow(/take letter/);
    expect(() => prototypeTakeFile("../x", "B")).toThrow(/draft name/);
  });

  it("gives each take the same ask in its own file, told to differ from the others", () => {
    const p = prototypeTakePrompt("inspa/drafts/welcome/B.tsx", "A welcome screen", "B", ["A", "B"]);
    expect(p).toContain("Create a new screen (a prototype page) in inspa/drafts/welcome/B.tsx");
    expect(p).toContain("A welcome screen");
    expect(p).toContain("This is take B of this screen");
    expect(p).toContain("beside take A in the same folder");
  });

  it("keeps a letter a flow take folder or an intent.md line still uses", () => {
    writeTake("welcome", "A");
    mkdirSync(path.join(draft("welcome"), "B"));
    expect(moreTakeLetters(root, "welcome")).toEqual(["C", "D"]);
  });
});

describe("refusals", () => {
  it("refuses past Z with a plain message and writes nothing", () => {
    for (const l of TAKE_LETTERS.slice(0, 25)) writeTake("welcome", l); // A to Y: one letter left
    const before = readdirSync(draft("welcome")).sort();
    expect(moreTakeLetters(root, "welcome", 1)).toEqual(["Z"]);
    expect(moreTakeLetters(root, "welcome")).toEqual({ ok: false, reason: "full", error: TAKES_FULL_MESSAGE });
    writeTake("welcome", "Z");
    expect(moreTakeLetters(root, "welcome", 1)).toMatchObject({ ok: false, reason: "full" });
    expect(TAKES_FULL_MESSAGE).not.toMatch(/inspa\/|\.tsx/);
    expect(readdirSync(draft("welcome")).sort()).toEqual([...before, "Z.tsx"].sort());
  });

  it("refuses a slug that is no screen draft, and a bad count", () => {
    expect(moreTakeLetters(root, "missing")).toMatchObject({ ok: false, reason: "not-found" });
    expect(moreTakeLetters(root, "../etc")).toMatchObject({ ok: false, reason: "not-found" });
    mkdirSync(draft("stat-card"), { recursive: true });
    writeFileSync(path.join(draft("stat-card"), "StatCard.tsx"), "");
    writeFileSync(path.join(draft("stat-card"), "StatCard.json"), "{}");
    expect(moreTakeLetters(root, "stat-card")).toMatchObject({ ok: false, reason: "not-found" });
    writeTake("welcome", "A");
    expect(moreTakeLetters(root, "welcome", 0)).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(moreTakeLetters(root, "welcome", 1.5)).toMatchObject({ ok: false, reason: "invalid-request" });
  });
});

describe("the pick", () => {
  beforeEach(() => {
    for (const l of ["A", "B", "C"]) writeTake("welcome", l);
    recordPrototypeAsk(root, "welcome", { prompt: "A welcome screen", by: "Maya", takes: ["A", "B", "C"] });
  });

  it("records status: picked B, marks the others rejected, and keeps every take's file", () => {
    const r = pickPrototypeTake(root, "welcome", "B", { why: "3 votes to 1", rejected: { A: "too busy", C: "weak on phone" } });
    expect(r).toEqual({ ok: true, slug: "welcome", take: "B", takes: ["A", "B", "C"], files: ["inspa/drafts/welcome/intent.md"] });
    const text = intent("welcome");
    expect(text).toMatch(/status: picked B/);
    expect(text).toMatch(/^A\b.*# rejected: "?too busy"?$/m);
    expect(text).toMatch(/^B\b.*# picked, 3 votes to 1$/m);
    expect(text).toMatch(/^C\b.*# rejected: "?weak on phone"?$/m);
    for (const l of ["A", "B", "C"]) expect(existsSync(path.join(draft("welcome"), `${l}.tsx`))).toBe(true);
  });

  it("marks the losers plain 'rejected' when no reason is given, and a later pick moves it", () => {
    pickPrototypeTake(root, "welcome", "B");
    expect(intent("welcome")).toMatch(/^C\b.*# rejected$/m);
    pickPrototypeTake(root, "welcome", "C");
    expect(intent("welcome")).toMatch(/status: picked C/);
  });

  it("refuses a take that isn't on disk, a bad letter or slug, and writes nothing", () => {
    const before = intent("welcome");
    expect(pickPrototypeTake(root, "welcome", "D")).toMatchObject({ ok: false, reason: "no-take" });
    expect(pickTakeRefusal(root, "welcome", "b")).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(pickTakeRefusal(root, "welcome", 3)).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(pickTakeRefusal(root, "nope", "A")).toMatchObject({ ok: false, reason: "not-found" });
    expect(pickTakeRefusal(root, "welcome", "B")).toBeUndefined();
    expect(intent("welcome")).toBe(before);
  });

  it("checks the request's reasons: strings only, letters only", () => {
    // Every pick is stamped with when it was made (#657: the Decisions panel's order).
    const now = () => new Date("2026-11-29T12:00:00.000Z");
    const at = "2026-11-29T12:00:00.000Z";
    expect(pickReasons({ why: "  clearer  ", rejected: { A: "busy", C: " " } }, now)).toEqual({ why: "clearer", rejected: { A: "busy" }, at });
    expect(pickReasons({}, now)).toEqual({ at });
    expect(() => pickReasons({ why: 3 })).toThrow(/why/);
    expect(() => pickReasons({ rejected: { a: "x" } })).toThrow(/rejected/);
    expect(() => pickReasons({ rejected: ["x"] })).toThrow(/rejected/);
  });
});
