/** Keeping a draft's intent.md up to date from what happens to it (#29 part 2). */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseIntent, readIntent } from "./draft-intent.js";
import {
  draftBy,
  gitUserName,
  promptReferences,
  recordDraftAsked,
  recordDraftPick,
  recordDraftStage,
  recordDraftTakes,
  recordOffSystem,
  takeSummary,
} from "./draft-record.js";

let root: string;
const file = (name: string) => path.join(root, "inspa", "drafts", name, "intent.md");
const text = (name: string) => readFileSync(file(name), "utf8");

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-draft-record-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("helpers", () => {
  it("takeSummary folds space, drops a lone #, and cuts long text at a word", () => {
    expect(takeSummary("  big preview,\n  one   button ")).toBe("big preview, one button");
    expect(takeSummary("has # hash")).toBe("has hash");
    expect(takeSummary("# heading and #1 and C#")).toBe("heading and #1 and C#");
    expect(takeSummary("")).toBe("");
    const long = takeSummary("First screen after sign-up. Calm, one action, show the dashboard is already full of their data.");
    expect(long).toBe("First screen after sign-up. Calm, one action…");
    expect(long.length).toBeLessThanOrEqual(48);
    expect(takeSummary("x".repeat(100), 10)).toBe(`${"x".repeat(9)}…`);
  });

  it("draftBy names the person and the agent the way the format does", () => {
    expect(draftBy({ person: "Maya", agent: "Claude Code" })).toBe("Maya, with Claude Code");
    expect(draftBy({ person: " Maya  Lee " })).toBe("Maya Lee");
    expect(draftBy({ agent: "Claude Code" })).toBe("Claude Code");
    expect(draftBy({ person: " ", agent: "" })).toBeUndefined();
  });

  it("gitUserName reads git's user.name, and is undefined outside git", () => {
    expect(gitUserName(root)).toSatisfy((v) => v === undefined || typeof v === "string");
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["config", "user.name", "Maya Lee"], { cwd: root });
    expect(gitUserName(root)).toBe("Maya Lee");
  });

  it("promptReferences finds web addresses once, without the sentence's punctuation", () => {
    expect(promptReferences("Like https://linear.app/welcome, but calmer (see http://x.dev/a_(b)). Again: https://linear.app/welcome.")).toEqual([
      "https://linear.app/welcome",
      "http://x.dev/a_(b)",
    ]);
    expect(promptReferences("no links here, just linear.app")).toEqual([]);
  });
});

describe("recordDraftAsked", () => {
  it("writes a new draft's record from its prompt, and the file reads back the same", () => {
    const r = recordDraftAsked(root, "welcome", {
      prompt: "First screen after sign-up. Calm, one action, show the\ndashboard is already full of their data. Like https://linear.app/welcome",
      by: draftBy({ person: "Maya", agent: "Claude Code" }),
      references: [".inspa/sketches/welcome.png"],
      takes: [{ letter: "A" }],
    });
    expect(text("welcome")).toBe(
      [
        "---",
        "draft: welcome",
        "status: draft",
        "by: Maya, with Claude Code",
        "references: [.inspa/sketches/welcome.png, https://linear.app/welcome]",
        "---",
        "## Asked",
        '"First screen after sign-up. Calm, one action, show the',
        ' dashboard is already full of their data. Like https://linear.app/welcome"',
        "## Takes",
        "A  First screen after sign-up. Calm, one action…",
        "",
      ].join("\n"),
    );
    const { source, ...rest } = r;
    expect(source).toBe(text("welcome"));
    const { source: _s, ...again } = parseIntent(text("welcome"));
    expect(again).toEqual(rest);
    // The workspace README comes with the first write.
    expect(readFileSync(path.join(root, "inspa", "README.md"), "utf8")).toContain("design workspace");
  });

  it("a later ask replaces Asked, adds its takes, and keeps who made it, earlier takes and a pick", () => {
    recordDraftAsked(root, "welcome", { prompt: "Calm welcome", by: "Maya", takes: [{ letter: "A", summary: "stat-first" }] });
    recordDraftPick(root, "welcome", "A");
    const r = recordDraftAsked(root, "welcome", {
      prompt: "Two more, bolder",
      by: "Sam",
      references: ["onboarding-ref.png"],
      takes: [
        { letter: "A", summary: "would replace A" },
        { letter: "B", summary: "big preview" },
        { letter: "C", summary: "split" },
      ],
    });
    expect(r.asked).toBe("Two more, bolder");
    expect(r.by).toBe("Maya");
    expect(r.status).toBe("picked A");
    expect(r.references).toEqual(["onboarding-ref.png"]);
    expect(r.takes).toEqual([
      { letter: "A", summary: "stat-first", note: "picked" },
      { letter: "B", summary: "big preview" },
      { letter: "C", summary: "split" },
    ]);
  });

  it("refuses an empty prompt, a bad draft name and a bad take letter, and writes nothing", () => {
    expect(() => recordDraftAsked(root, "welcome", { prompt: "  " })).toThrow(/cannot be empty/);
    expect(() => recordDraftAsked(root, "Welcome", { prompt: "x" })).toThrow();
    expect(() => recordDraftAsked(root, "welcome", { prompt: "x", takes: [{ letter: "a" }] })).toThrow(/Not a take letter/);
    expect(readIntent(root, "welcome")).toBeUndefined();
  });
});

describe("recordDraftTakes / recordDraftPick", () => {
  it("builds the master doc's takes, notes lined up two spaces after the longest summary", () => {
    recordDraftAsked(root, "welcome", { prompt: "First screen after sign-up.", takes: [{ letter: "A", summary: "stat-first, two cards" }] });
    recordDraftTakes(root, "welcome", [
      { letter: "B", summary: "big preview, one button" },
      { letter: "C", summary: "split layout" },
    ]);
    const r = recordDraftPick(root, "welcome", "B", { why: "3 votes to 1", rejected: { A: '"too busy"', C: "weak on phone" } });
    expect(r.status).toBe("picked B");
    expect(text("welcome")).toContain(
      ["## Takes", 'A  stat-first, two cards    # rejected: "too busy"', "B  big preview, one button  # picked, 3 votes to 1", "C  split layout             # rejected: weak on phone", ""].join("\n"),
    );
  });

  it("a new pick moves the picked note, marks the old pick rejected, and keeps a hand-written verdict", () => {
    recordDraftAsked(root, "welcome", { prompt: "x", takes: [{ letter: "A" }, { letter: "B" }, { letter: "C" }] });
    recordDraftPick(root, "welcome", "A", { why: "first look" });
    // Someone writes their own verdict on C by hand.
    writeFileSync(file("welcome"), text("welcome").replace(/^C {2}x.*$/m, "C  x   # Sam likes it, keep"));
    const r = recordDraftPick(root, "welcome", "B");
    expect(r.takes.map((t) => [t.letter, t.note])).toEqual([
      ["A", "rejected"],
      ["B", "picked"],
      ["C", "Sam likes it, keep"],
    ]);
    expect(r.status).toBe("picked B");
  });

  it("picking a letter the record has no line for adds one, and a take's note survives a new summary", () => {
    recordDraftAsked(root, "welcome", { prompt: "x", takes: [{ letter: "A" }] });
    recordDraftPick(root, "welcome", "B");
    const r = recordDraftTakes(root, "welcome", [{ letter: "B", summary: "big # preview" }]);
    expect(r.takes).toEqual([
      { letter: "A", summary: "x", note: "rejected" },
      { letter: "B", summary: "big preview", note: "picked" },
    ]);
    expect(parseIntent(text("welcome")).takes).toEqual(r.takes);
  });
});

describe("recordDraftStage", () => {
  it("moves up the ladder and never back down", () => {
    recordDraftAsked(root, "welcome", { prompt: "x", takes: [{ letter: "A" }] });
    expect(recordDraftPick(root, "welcome", "A").status).toBe("picked A");
    expect(recordDraftStage(root, "welcome", "draft").status).toBe("picked A");
    expect(recordDraftStage(root, "welcome", "proposal").status).toBe("proposal");
    expect(recordDraftStage(root, "welcome", "handed-off").status).toBe("handed-off");
    expect(recordDraftStage(root, "welcome", "proposal").status).toBe("handed-off");
    expect(recordDraftAsked(root, "welcome", { prompt: "y" }).status).toBe("handed-off");
    // The pick's note stays on its take after the status moves on.
    expect(readIntent(root, "welcome")!.takes[0]).toEqual({ letter: "A", summary: "x", note: "picked" });
  });

  it("gives a draft with no intent.md one, and refuses what is not a stage", () => {
    expect(recordDraftStage(root, "stat-card-dense", "proposal")).toMatchObject({ draft: "stat-card-dense", status: "proposal" });
    expect(text("stat-card-dense")).toBe("---\ndraft: stat-card-dense\nstatus: proposal\n---\n");
    expect(() => recordDraftStage(root, "welcome", "picked A" as never)).toThrow(/Not a draft stage/);
    expect(() => recordDraftStage(root, "welcome", "done" as never)).toThrow(/Not a draft stage/);
  });
});

describe("recordOffSystem", () => {
  it("adds, replaces and (with replace) drops proposed tokens; a run of spaces in a value reads back", () => {
    recordDraftAsked(root, "welcome", { prompt: "x" });
    recordOffSystem(root, "welcome", [{ token: "--radius-xl", value: "20px", note: "proposed token, not in tokens.css" }]);
    let r = recordOffSystem(root, "welcome", [{ token: "--shadow-3", value: "0 1px  2px  black" }]);
    expect(r.offSystem).toEqual([
      { token: "--radius-xl", value: "20px", note: "proposed token, not in tokens.css" },
      { token: "--shadow-3", value: "0 1px 2px black" },
    ]);
    expect(parseIntent(text("welcome")).offSystem).toEqual(r.offSystem);
    r = recordOffSystem(root, "welcome", [{ token: "--radius-xl", value: "24px" }], { replace: true });
    expect(r.offSystem).toEqual([{ token: "--radius-xl", value: "24px" }]);
    expect(text("welcome")).toContain("## Off-system\n--radius-xl: 24px\n");
    expect(() => recordOffSystem(root, "welcome", [{ token: "radius xl", value: "1px" }])).toThrow(/Not a token name/);
    expect(() => recordOffSystem(root, "welcome", [{ token: "--a", value: " " }])).toThrow(/needs a value/);
  });
});

describe("hand edits", () => {
  it("keep their extra key, section, comments and spacing through every recorder", () => {
    const dir = path.join(root, "inspa", "drafts", "welcome");
    mkdirSync(dir, { recursive: true });
    const hand = [
      "---",
      "draft: welcome",
      "status: draft   # sketch | draft | proposal | handed-off",
      "owner: design-team",
      "---",
      "Notes before the first section stay.",
      "",
      "## Asked",
      '"Calm"',
      "",
      "## Takes",
      "A  stat-first     # too busy?",
      "",
      "## Notes",
      "Sam: check on phone.",
      "",
    ].join("\n");
    writeFileSync(file("welcome"), hand);
    recordDraftTakes(root, "welcome", [{ letter: "B", summary: "big preview" }]);
    recordDraftPick(root, "welcome", "B", { why: "calmer" });
    recordOffSystem(root, "welcome", [{ token: "--radius-xl", value: "20px" }]);
    expect(text("welcome")).toBe(
      [
        "---",
        "draft: welcome",
        "status: picked B   # sketch | draft | proposal | handed-off",
        "owner: design-team",
        "---",
        "Notes before the first section stay.",
        "",
        "## Asked",
        '"Calm"',
        "",
        "## Takes",
        "A  stat-first     # too busy?",
        "B  big preview    # picked, calmer",
        "",
        "## Off-system",
        "--radius-xl: 20px",
        "## Notes",
        "Sam: check on phone.",
        "",
      ].join("\n"),
    );
  });

  it("a call that changes nothing leaves the file alone", () => {
    recordDraftAsked(root, "welcome", { prompt: "Calm", takes: [{ letter: "A" }] });
    const old = new Date(2020, 0, 1);
    utimesSync(file("welcome"), old, old);
    recordDraftAsked(root, "welcome", { prompt: "Calm", takes: [{ letter: "A" }] });
    recordDraftStage(root, "welcome", "draft");
    expect(statSync(file("welcome")).mtimeMs).toBe(old.getTime());
  });
});

describe("public API", () => {
  it("is exported from @inspa/core", async () => {
    const core = (await import("./index.js")) as Record<string, unknown>;
    for (const fn of ["recordDraftAsked", "recordDraftTakes", "recordDraftPick", "recordDraftStage", "recordOffSystem", "takeSummary", "draftBy", "gitUserName", "promptReferences", "withOffSystem"]) {
      expect(typeof core[fn], fn).toBe("function");
    }
  });
});
