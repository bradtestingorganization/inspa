/** A draft's intent record (#29 part 1): `inspa/drafts/<name>/intent.md`, one reader and one writer. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DESIGN_README } from "./design-workspace.js";
import {
  formatIntent,
  isIntentStatus,
  parseIntent,
  pickedTake,
  readIntent,
  withPick,
  withReference,
  withStatus,
  withOffSystem,
  withTake,
  withTakeShot,
  writeIntent,
  type IntentRecord,
} from "./draft-intent.js";

// The master doc's record (Simple and Pro › MODE-Drafts, "An intent record"), character for character.
const EXAMPLE = `---
draft: welcome
status: picked B   # sketch | draft | proposal | handed-off
by: Maya, with Claude Code
references: [onboarding-ref.png, linear.app/welcome]
---
## Asked
"First screen after sign-up. Calm, one action, show the
 dashboard is already full of their data."
## Takes
A  stat-first, two cards      # rejected: "too busy"
B  big preview, one button    # picked, 3 votes to 1
C  split layout               # rejected: weak on phone
## Off-system
--radius-xl: 20px  proposed token, not in tokens.css
`;

const EMPTY: IntentRecord = { draft: "", references: [], takes: [], offSystem: [] };

describe("parseIntent", () => {
  it("reads the master doc's example", () => {
    const { source, ...r } = parseIntent(EXAMPLE);
    expect(source).toBe(EXAMPLE);
    expect(r).toEqual({
      draft: "welcome",
      status: "picked B",
      by: "Maya, with Claude Code",
      references: ["onboarding-ref.png", "linear.app/welcome"],
      asked: "First screen after sign-up. Calm, one action, show the\ndashboard is already full of their data.",
      takes: [
        { letter: "A", summary: "stat-first, two cards", note: 'rejected: "too busy"' },
        { letter: "B", summary: "big preview, one button", note: "picked, 3 votes to 1" },
        { letter: "C", summary: "split layout", note: "rejected: weak on phone" },
      ],
      offSystem: [{ token: "--radius-xl", value: "20px", note: "proposed token, not in tokens.css" }],
    });
    expect(pickedTake(r)).toBe("B");
  });

  it("reads an empty file as an empty record", () => {
    expect(parseIntent("")).toEqual({ ...EMPTY, source: "" });
  });

  it("reads quoted values, block lists and CRLF line ends", () => {
    const r = parseIntent(
      ["---", 'draft: "welcome"', "by: 'Maya''s team'  # who", "references:", "  - a.png", '  - "b, c.png"', "---", "## Takes", "A", ""].join("\r\n"),
    );
    expect(r).toMatchObject({ draft: "welcome", by: "Maya's team", references: ["a.png", "b, c.png"], takes: [{ letter: "A", summary: "" }] });
  });

  it("leaves out a status it does not know, and keeps the first of two takes with one letter", () => {
    const r = parseIntent("---\nstatus: wip\n---\n## Takes\nA  one\nA  two\n");
    expect(r.status).toBeUndefined();
    expect(r.takes).toEqual([{ letter: "A", summary: "one" }]);
  });

  it("reads a spaced # in front matter as a comment, but not a # inside a word or URL", () => {
    const r = parseIntent("---\nby: Team #2\nreferences: [linear.app/welcome#hero]\n---\n## Takes\nA  the #1 layout\n");
    expect(r.by).toBe("Team");
    expect(r.references).toEqual(["linear.app/welcome#hero"]);
    expect(r.takes).toEqual([{ letter: "A", summary: "the #1 layout" }]);
  });
});

describe("formatIntent round trip", () => {
  it("writes the master doc's example back byte for byte", () => {
    expect(formatIntent(parseIntent(EXAMPLE))).toBe(EXAMPLE);
  });

  it("writes an empty file back empty", () => {
    expect(formatIntent(parseIntent(""))).toBe("");
    expect(formatIntent(EMPTY)).toBe("");
  });

  it("keeps a hand-edited file's extra key, extra section, comments and spacing", () => {
    const hand = `---
draft: welcome
owner: design-team        # not a key inspa knows
status: draft
references:
  - onboarding-ref.png
---

Notes before the first section stay too.

## Asked
Make the welcome screen calmer.

## Takes
<!-- B is the one Maya liked -->
A    stat-first      # meh
B  big preview

## Notes
- Check it on a phone.
- ## not a heading inside a list
### A smaller heading
## Off-system
--shadow-soft: 0 1px 2px rgba(0, 0, 0, 0.1)
`;
    const r = parseIntent(hand);
    expect(r).toMatchObject({
      draft: "welcome",
      status: "draft",
      references: ["onboarding-ref.png"],
      asked: "Make the welcome screen calmer.",
      takes: [{ letter: "A", summary: "stat-first", note: "meh" }, { letter: "B", summary: "big preview" }],
      offSystem: [{ token: "--shadow-soft", value: "0 1px 2px rgba(0, 0, 0, 0.1)" }],
    });
    expect(formatIntent(r)).toBe(hand);

    // An update rewrites only the lines it changes.
    const picked = withPick(withReference(r, "linear.app/welcome"), "B", "calmer");
    expect(formatIntent(picked)).toBe(
      hand
        .replace("status: draft\n", "status: picked B\n")
        .replace("references:\n  - onboarding-ref.png\n", "references: [onboarding-ref.png, linear.app/welcome]\n")
        .replace("B  big preview\n", "B  big preview       # picked, calmer\n"),
    );
  });

  it("keeps CRLF line ends and a missing final newline", () => {
    const text = "---\r\ndraft: welcome\r\nmood: calm\r\n---\r\n## Takes\r\nA  one";
    expect(formatIntent(parseIntent(text))).toBe(text);
    expect(formatIntent(withTake(parseIntent(text), { letter: "B", summary: "two" }))).toBe(`${text}\nB  two\n`);
  });

  it("keeps an unknown status line until the status is set", () => {
    const text = "---\ndraft: welcome\nstatus: wip   # ours\n---\n";
    expect(formatIntent(parseIntent(text))).toBe(text);
    expect(formatIntent(withStatus(parseIntent(text), "proposal"))).toBe("---\ndraft: welcome\nstatus: proposal   # ours\n---\n");
  });

  it("keeps the example's comments and columns through every updater", () => {
    let r = parseIntent(EXAMPLE);
    r = withTake(r, { letter: "D", summary: "dark variant", note: "new" });
    r = withPick(r, "C", "works on phone after all");
    r = withReference(r, "onboarding-ref.png"); // already there: no change
    r = withStatus(r, "handed-off");
    expect(formatIntent(r)).toBe(`---
draft: welcome
status: handed-off   # sketch | draft | proposal | handed-off
by: Maya, with Claude Code
references: [onboarding-ref.png, linear.app/welcome]
---
## Asked
"First screen after sign-up. Calm, one action, show the
 dashboard is already full of their data."
## Takes
A  stat-first, two cards      # rejected: "too busy"
B  big preview, one button
C  split layout               # picked, works on phone after all
D  dark variant               # new
## Off-system
--radius-xl: 20px  proposed token, not in tokens.css
`);
  });

  it("writes a record made from scratch in the format's order", () => {
    let r: IntentRecord = { ...EMPTY, draft: "welcome", status: "draft", by: "Maya, with Claude Code", asked: "First screen.\nCalm." };
    r = withReference(r, "onboarding-ref.png");
    r = withTake(r, { letter: "A", summary: "stat-first, two cards", note: 'rejected: "too busy"' });
    r = withTake(r, { letter: "B", summary: "big preview, one button" });
    r = withPick(r, "B", "3 votes to 1");
    r = { ...r, offSystem: [{ token: "--radius-xl", value: "20px", note: "proposed token, not in tokens.css" }] };
    const text = formatIntent(r);
    expect(text).toBe(`---
draft: welcome
status: picked B
by: Maya, with Claude Code
references: [onboarding-ref.png]
---
## Asked
"First screen.
 Calm."
## Takes
A  stat-first, two cards    # rejected: "too busy"
B  big preview, one button  # picked, 3 votes to 1
## Off-system
--radius-xl: 20px  proposed token, not in tokens.css
`);
    const { source: _source, ...back } = parseIntent(text);
    expect(back).toEqual(r);
  });

  it("quotes values that would not read back, and reads them back", () => {
    const r: IntentRecord = { ...EMPTY, draft: "x", by: "#1 fan", references: ["a, b.png", "[c]"] };
    const text = formatIntent(r);
    expect(text).toBe('---\ndraft: x\nby: "#1 fan"\nreferences: ["a, b.png", "[c]"]\n---\n');
    expect(parseIntent(text)).toMatchObject({ by: "#1 fan", references: ["a, b.png", "[c]"] });
  });

  it("adds a missing key and section where the format puts them", () => {
    const text = "---\ndraft: welcome\nmood: calm\n---\n## Notes\nhi\n";
    const r = withTake(withStatus(parseIntent(text), "sketch"), { letter: "A", summary: "first" });
    expect(formatIntent(r)).toBe("---\ndraft: welcome\nstatus: sketch\nmood: calm\n---\n## Notes\nhi\n## Takes\nA  first\n");
  });

  it("drops a section the record emptied", () => {
    const r = { ...parseIntent(EXAMPLE), asked: undefined, offSystem: [] };
    expect(formatIntent(r)).toBe(EXAMPLE.replace(/## Asked\n[\s\S]*?## Takes/, "## Takes").replace(/## Off-system\n.*\n/, ""));
  });
});

describe("updaters", () => {
  const base = parseIntent(EXAMPLE);

  it("never change the record they are given", () => {
    const before = structuredClone(base);
    withTake(base, { letter: "B", summary: "changed" });
    withPick(base, "A");
    withReference(base, "new.png");
    withStatus(base, "proposal");
    expect(base).toEqual(before);
  });

  it("withTake replaces a take where it stands and adds new ones at the end", () => {
    expect(withTake(base, { letter: "B", summary: " big preview " }).takes.map((t) => t.letter + t.summary)).toEqual([
      "Astat-first, two cards",
      "Bbig preview",
      "Csplit layout",
    ]);
    expect(withTake(base, { letter: "D", summary: "dark" }).takes.at(-1)).toEqual({ letter: "D", summary: "dark" });
    expect(() => withTake(base, { letter: "d", summary: "x" })).toThrow(/take letter/);
    expect(() => withTake(base, { letter: "D", summary: "two\nlines" })).toThrow(/one line/);
  });

  it("withPick sets the status and moves the picked note", () => {
    const r = withPick(base, "A");
    expect(r.status).toBe("picked A");
    expect(pickedTake(r)).toBe("A");
    expect(r.takes).toEqual([
      { letter: "A", summary: "stat-first, two cards", note: "picked" },
      { letter: "B", summary: "big preview, one button" },
      { letter: "C", summary: "split layout", note: "rejected: weak on phone" },
    ]);
    expect(() => withPick(base, "Z")).toThrow(/No take/);
  });

  it("withReference adds once and refuses an empty one", () => {
    expect(withReference(base, "  shot.png ").references).toEqual(["onboarding-ref.png", "linear.app/welcome", "shot.png"]);
    expect(withReference(base, "linear.app/welcome")).toBe(base);
    expect(() => withReference(base, " ")).toThrow(/empty/);
  });

  it("withStatus takes only the format's statuses", () => {
    expect(withStatus(base, "handed-off").status).toBe("handed-off");
    expect(withStatus(base, "picked C").status).toBe("picked C");
    expect(() => withStatus(base, "done" as never)).toThrow(/Not a draft status/);
    expect(["sketch", "draft", "proposal", "handed-off", "picked A", "picked mix"].every(isIntentStatus)).toBe(true);
    expect(["picked", "picked a", "picked Mix", "Draft", "", 3].some(isIntentStatus)).toBe(false);
  });

  it("withOffSystem adds or replaces a token where it stands, and refuses what would not read back", () => {
    const r = withOffSystem(base, { token: "--shadow-3", value: "0 1px  2px", note: "new" });
    expect(r.offSystem.at(-1)).toEqual({ token: "--shadow-3", value: "0 1px 2px", note: "new" });
    expect(withOffSystem(base, { token: "--radius-xl", value: "24px" }).offSystem).toEqual([{ token: "--radius-xl", value: "24px" }]);
    expect(() => withOffSystem(base, { token: "a b", value: "1px" })).toThrow(/token name/);
    expect(() => withOffSystem(base, { token: "--a:b", value: "1px" })).toThrow(/token name/);
    expect(() => withOffSystem(base, { token: "--a", value: "1px\n2px" })).toThrow(/one line/);
    expect(() => withOffSystem(base, { token: "--a", value: "  " })).toThrow(/needs a value/);
  });
});

// QA on PR #161: two records that formatIntent wrote and parseIntent read back differently.
describe("lines that must read back", () => {
  const round = (r: IntentRecord) => {
    const { source: _s, ...back } = parseIntent(formatIntent(r));
    return back;
  };

  it("a take's summary never holds a lone #: withTake refuses one, a hand-built record loses it", () => {
    expect(() => withTake(EMPTY, { letter: "A", summary: "has # hash" })).toThrow(/lone "#"/);
    expect(() => withTake(EMPTY, { letter: "A", summary: "ends with #" })).toThrow(/lone "#"/);
    expect(withTake(EMPTY, { letter: "A", summary: "issue #12 in C#" }).takes[0]!.summary).toBe("issue #12 in C#");
    const built: IntentRecord = { ...EMPTY, draft: "w", takes: [{ letter: "A", summary: "has # hash", note: "n" }] };
    expect(round(built).takes).toEqual([{ letter: "A", summary: "has hash", note: "n" }]);
  });

  it("an off-system value with a run of spaces is written with one, so its note stays its note", () => {
    const built: IntentRecord = { ...EMPTY, draft: "w", offSystem: [{ token: "--a", value: "1px  2px", note: "two values" }] };
    expect(formatIntent(built)).toContain("--a: 1px 2px  two values\n");
    expect(round(built).offSystem).toEqual([{ token: "--a", value: "1px 2px", note: "two values" }]);
  });
});

// #305: a take line links its screenshot, `[shot](shots/A.png)`, between the summary and the note.
describe("take shot links", () => {
  it("reads a shot link off the end of a take's summary, with or without a note", () => {
    const r = parseIntent("## Takes\nA  stat-first  [shot](shots/A.png)  # rejected\nB  big preview [shot](shots/B.png)\nC  no shot\n");
    expect(r.takes).toEqual([
      { letter: "A", summary: "stat-first", shot: "shots/A.png", note: "rejected" },
      { letter: "B", summary: "big preview", shot: "shots/B.png" },
      { letter: "C", summary: "no shot" },
    ]);
  });

  it("withTakeShot links a take, lines the notes up past the link, and keeps the rest of the file", () => {
    const linked = withTakeShot(parseIntent(EXAMPLE), "B", "shots/B.png");
    const text = formatIntent(linked);
    expect(text).toContain("B  big preview, one button  [shot](shots/B.png)  # picked, 3 votes to 1\n");
    expect(text.replace("  [shot](shots/B.png)  # picked", "    # picked")).toBe(EXAMPLE);
    expect(parseIntent(text).takes[1]).toEqual({ letter: "B", summary: "big preview, one button", shot: "shots/B.png", note: "picked, 3 votes to 1" });
    // dropping the link redraws the line plainly; the other lines stay byte for byte
    expect(formatIntent(withTakeShot(parseIntent(text), "B", undefined))).toContain("\nB  big preview, one button    # picked, 3 votes to 1\n");
  });

  it("a fresh record lines its notes up past the longest line, link included", () => {
    let r = withTake(EMPTY, { letter: "A", summary: "one", note: "rejected" });
    r = withTake(r, { letter: "B", summary: "two" });
    r = withTakeShot(r, "A", "shots/A.png");
    expect(formatIntent({ ...r, draft: "w" })).toContain("## Takes\nA  one  [shot](shots/A.png)  # rejected\nB  two\n");
  });

  it("withTake and withPick keep a take's link; withTakeShot never adds a take or a bad path", () => {
    let r = withTakeShot(withTake(EMPTY, { letter: "A", summary: "one" }), "A", "shots/A.png");
    r = withTake(r, { letter: "A", summary: "one, re-described", note: "n" });
    expect(r.takes[0]!.shot).toBe("shots/A.png");
    r = withPick(withTake(r, { letter: "B", summary: "two" }), "A");
    r = withPick(r, "B");
    expect(r.takes[0]).toEqual({ letter: "A", summary: "one, re-described", shot: "shots/A.png" });
    expect(withTakeShot(r, "C", "shots/C.png")).toBe(r);
    expect(withTakeShot(r, "A", "shots/A.png")).toBe(r);
    expect(() => withTakeShot(r, "A", "shots/my shot.png")).toThrow(/shot path/);
    expect(() => withTake(r, { letter: "A", summary: "x", shot: "a)b" })).toThrow(/shot path/);
  });
});

describe("readIntent / writeIntent", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "inspa-intent-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const file = (name: string) => path.join(root, "inspa", "drafts", name, "intent.md");

  it("is undefined for a draft with no intent.md, and refuses a bad name", () => {
    expect(readIntent(root, "welcome")).toBeUndefined();
    expect(() => readIntent(root, "../welcome")).toThrow(/Not a draft name/);
  });

  it("creates the workspace and the draft folder, and reads back what it wrote", () => {
    const written = writeIntent(root, "welcome", withStatus(EMPTY, "sketch"));
    expect(readFileSync(file("welcome"), "utf8")).toBe("---\ndraft: welcome\nstatus: sketch\n---\n");
    expect(readFileSync(path.join(root, "inspa", "README.md"), "utf8")).toBe(DESIGN_README);
    expect(written).toEqual(readIntent(root, "welcome"));
    expect(written.draft).toBe("welcome");
  });

  it("updates a hand-edited file in place", () => {
    mkdirSync(path.dirname(file("welcome")), { recursive: true });
    writeFileSync(file("welcome"), EXAMPLE.replace("## Off-system", "## Notes\nkeep me\n## Off-system"));
    const r = readIntent(root, "welcome");
    expect(r).toBeDefined();
    writeIntent(root, "welcome", withStatus(r as IntentRecord, "proposal"));
    expect(readFileSync(file("welcome"), "utf8")).toBe(
      EXAMPLE.replace("status: picked B ", "status: proposal ").replace("## Off-system", "## Notes\nkeep me\n## Off-system"),
    );
  });

  it("refuses a bad name or another draft's record before writing anything", () => {
    expect(() => writeIntent(root, "Welcome", EMPTY)).toThrow(/Not a draft name/);
    expect(() => writeIntent(root, "welcome", { ...EMPTY, draft: "other" })).toThrow(/for draft "other"/);
    expect(existsSync(path.join(root, "inspa"))).toBe(false);
  });

  it("refuses when inspa is a file", () => {
    writeFileSync(path.join(root, "inspa"), "not a folder");
    expect(() => writeIntent(root, "welcome", EMPTY)).toThrow(/not a folder/);
  });
});

describe("public API", () => {
  it("is exported from @inspa/core", async () => {
    const core = await import("./index.js");
    for (const name of ["parseIntent", "formatIntent", "withTake", "withPick", "withReference", "withStatus", "readIntent", "writeIntent", "isIntentStatus", "pickedTake", "DRAFT_STAGES"]) {
      expect(core).toHaveProperty(name);
    }
  });
});
