import { describe, expect, it } from "vitest";
import { FILE_DEPTHS, type FileDepth } from "./fileDepth.js";
import {
  DEPTH_APPLIES_TO,
  SHELL_PART_BOARDS,
  SHELL_PART_GROUPS,
  SHELL_PART_IDS,
  SHELL_WORDS,
  SIZE_PRESETS,
  shellParts,
  shellShow,
  wordsIn,
  type ShellPartId,
} from "./parts.js";
import { gitWordsIn, holdChipLine, optionFrameHeader, runCardLine, shellDepth, shellLine } from "./shell.js";

const draft = shellParts("draft");
const repo = shellParts("repo");
const code = shellParts("repo+code");
const shownIn = (parts: ReturnType<typeof shellParts>, group: string) =>
  parts.filter((p) => p.group === group && p.visible && !p.id.includes(".")).map((p) => p.id);

describe("SY-3: one set of parts, three file depths", () => {
  it("linking a draft only flips visibility: the same parts, IDs and order, nothing converted or moved", () => {
    const strip = (parts: typeof draft) => parts.map(({ visible: _visible, ...rest }) => rest);
    expect(strip(draft)).toEqual(strip(repo));
    expect(strip(repo)).toEqual(strip(code));
    expect(draft.map((p) => p.id)).toEqual(SHELL_PART_IDS);
    expect(draft.filter((p, i) => p.visible !== repo[i]!.visible).length).toBeGreaterThan(0);
    expect(repo.filter((p, i) => p.visible !== code[i]!.visible).length).toBeGreaterThan(0);
  });

  it("each depth shows everything the one before it shows", () => {
    for (const [less, more] of [
      [draft, repo],
      [repo, code],
    ] as const) {
      less.forEach((p, i) => {
        if (p.visible) expect(more[i]!.visible, p.id).toBe(true);
      });
    }
    expect(code.every((p) => p.visible)).toBe(true);
  });

  it("has every part once, each in one of SY-3's groups, with E02 IDs", () => {
    expect(new Set(SHELL_PART_IDS).size).toBe(SHELL_PART_IDS.length);
    for (const p of code) {
      expect(SHELL_PART_GROUPS).toContain(p.group);
      expect(p.id).toMatch(/^(SH|FR|OV|PN|IN|CM|RN)-\d+(\.[a-z-]+)?$/);
    }
    expect(Object.keys(SHELL_PART_BOARDS)).toEqual([...SHELL_PART_GROUPS]);
  });

  it("a piece of a part only shows where its part shows", () => {
    for (const parts of [draft, repo, code]) {
      const byId = new Map(parts.map((p) => [p.id, p]));
      for (const p of parts.filter((x) => x.id.includes("."))) {
        const parent = byId.get(p.id.split(".")[0] as ShellPartId);
        expect(parent, p.id).toBeDefined();
        if (p.visible) expect(parent!.visible, p.id).toBe(true);
      }
    }
  });

  it("has no depth switch (SH-15 goes, Decisions › Files, not modes)", () => {
    expect(SHELL_PART_IDS).not.toContain("SH-15");
  });

  it("Islands: a draft has mark, file, History, Share and Make it real; a repo file adds status, session chip, steps", () => {
    expect(shownIn(draft, "islands")).toEqual(["SH-7", "SH-8", "SH-9", "SH-12", "SH-13", "SH-14", "SH-16", "SH-17"]);
    const d = shellShow("draft");
    const r = shellShow("repo");
    expect([d["SH-10"], d["SH-11"], d["SH-12.count"]]).toEqual([false, false, false]);
    expect([r["SH-10"], r["SH-11"], r["SH-12.count"]]).toEqual([true, true, true]);
    expect(SHELL_WORDS.draft.handOff).toBe("Make it real");
    expect(SHELL_WORDS.repo.handOff).toBe("Send to dev");
    expect(SHELL_WORDS["repo+code"].handOff).toBe("Open pull request");
    expect([r["SH-17.push"], r["SH-10.terminal"]]).toEqual([false, false]);
    expect([shellShow("repo+code")["SH-17.push"], shellShow("repo+code")["SH-10.terminal"]]).toEqual([true, true]);
  });

  it("Rail: a draft has Pages, Layers, Library, Comments, Decisions; a repo file Screens, Layers, Library, Checks, Comments, Decisions", () => {
    const rail = (depth: FileDepth) => {
      const show = shellShow(depth);
      const words = SHELL_WORDS[depth].rail;
      return (["PN-3", "PN-4", "PN-5", "PN-8", "PN-9", "PN-10"] as const).filter((id) => show[id]).map((id) => words[id]);
    };
    expect(rail("draft")).toEqual(["Pages", "Layers", "Library", "Comments", "Decisions"]);
    expect(rail("repo")).toEqual(["Screens", "Layers", "Library", "Checks", "Comments", "Decisions"]);
  });

  it("Frames: a draft has page names and Phone, Tablet, Desktop; a repo file adds routes and breakpoints", () => {
    const d = shellShow("draft");
    const r = shellShow("repo");
    expect([d["FR-2"], d["FR-2.route"], d["FR-5"], d["FR-5.breakpoints"]]).toEqual([true, false, true, false]);
    expect([r["FR-2.route"], r["FR-5.breakpoints"]]).toEqual([true, true]);
    expect(SHELL_WORDS.draft.states).toBe("Looks like");
    expect(SHELL_WORDS.draft.sizes.map((s) => s.label)).toEqual(["Phone", "Tablet", "Desktop"]);
    expect(SIZE_PRESETS.map((s) => s.width)).toEqual([390, 834, 1440]);
    // "Compare with main" names a branch: "I ship code" only.
    expect([r["FR-11.compare"], shellShow("repo+code")["FR-11.compare"]]).toEqual([false, true]);
  });

  it("Overlay: a draft has the outline and a plain name; a repo file adds component, file and line, measure, spacing", () => {
    const d = shellShow("draft");
    const r = shellShow("repo");
    expect([d["OV-1"], d["OV-3"], d["OV-3.source"], d["OV-5"], d["OV-6"]]).toEqual([true, true, false, false, false]);
    expect([r["OV-3.source"], r["OV-5"], r["OV-6"]]).toEqual([true, true, true]);
  });

  it("Inspector: a draft has swatches and steps, Just this or Everywhere; a repo file every section, scope chip, props, Code", () => {
    const d = shellShow("draft");
    const r = shellShow("repo");
    expect([d["IN-3"], d["IN-5"], d["IN-12"], d["IN-2.source"]]).toEqual([false, false, false, false]);
    expect([r["IN-3"], r["IN-5"], r["IN-12"], r["IN-2.source"]]).toEqual([true, true, true, true]);
    expect(SHELL_WORDS.draft.appliesTo).toEqual(["Just this", "Everywhere"]);
    expect(SHELL_WORDS.draft.spacingSteps).toEqual(["Tight", "Normal", "Roomy"]);
  });

  it("Composer: one result by default with ×3 a tap away in every file; a repo file adds ⌘K, mentions, rule chip, agent picker", () => {
    const d = shellShow("draft");
    const r = shellShow("repo");
    expect([d["CM-7"], d["CM-3.shortcut"], d["CM-5"], d["CM-8"], d["CM-9"]]).toEqual([true, false, false, false, false]);
    expect([r["CM-3.shortcut"], r["CM-5"], r["CM-8"], r["CM-9"]]).toEqual([true, true, true, true]);
    for (const depth of FILE_DEPTHS) expect(shellDepth(depth).defaultOptions).toBe(1);
    expect(SHELL_WORDS.draft.send).toBe("Go");
  });

  it("Runs: a draft says Working…, Needs you, Checked or Needs a look, no score; a repo file has steps, files, costs, score", () => {
    const d = shellShow("draft");
    const r = shellShow("repo");
    expect([d["RN-3.file"], d["RN-3.step"], d["RN-3.cost"], d["RN-12"], d["RN-11"]]).toEqual([false, false, false, false, true]);
    expect([r["RN-3.file"], r["RN-3.step"], r["RN-3.cost"], r["RN-12"], r["RN-3.terminal"]]).toEqual([true, true, true, true, false]);
    expect(shellShow("repo+code")["RN-3.terminal"]).toBe(true);
    expect(SHELL_WORDS.draft.runs).toEqual({ working: "Working…", needsYou: "Needs you" });
    expect(SHELL_WORDS.draft.checked).toEqual({ passed: "Checked", needsLook: "Needs a look" });
  });

  it("agrees with the flags the shell reads, so nothing hides twice or not at all", () => {
    for (const d of FILE_DEPTHS) {
      const s = shellDepth(d);
      expect(s.show["PN-4"]).toBe(s.layers);
      expect(s.show["RN-3.terminal"]).toBe(s.terminal);
      expect(s.show["RN-3.file"]).toBe(s.filePaths);
      expect(s.show["OV-3.source"]).toBe(s.filePaths);
      expect(s.show["IN-14.names"]).toBe(s.tokenNames);
      expect(s.show["IN-12"]).toBe(s.diff);
      expect(s.show["SH-17.push"]).toBe(s.gitWords);
      expect(s.words.handOff).toBe(s.leaving.label);
    }
  });

  it("says which files are drafts as the board does", () => {
    expect(DEPTH_APPLIES_TO.draft).toEqual(["Blank drafts", "prompts", "explore projects", "imports with no repo yet", "HTML/CSS folders with no repo"]);
  });
});

describe("the git-word guard walks every word the shell shows", () => {
  it('no draft or repo-file word is a git word; only "I ship code" may have them', () => {
    for (const depth of ["draft", "repo"] as const) {
      for (const word of wordsIn(SHELL_WORDS[depth])) expect(gitWordsIn(word), `${depth}: ${word}`).toEqual([]);
    }
  });

  it("every part's name is guarded at every depth: shown names never carry git words without I ship code", () => {
    for (const depth of ["draft", "repo"] as const) {
      for (const p of shellParts(depth).filter((x) => x.visible)) {
        // A part the shell shows names no git word, so its label never needs swapping.
        expect(gitWordsIn(p.name), `${depth}: ${p.id} ${p.name}`).toEqual([]);
      }
    }
    // The walk can fail: "I ship code" shows parts that do name git ("Compare with main", "Push").
    const named = shellParts("repo+code").filter((p) => p.visible && gitWordsIn(p.name).length > 0);
    expect(named.map((p) => p.id)).toEqual(expect.arrayContaining(["SH-17.push", "FR-11.compare"]));
  });

  it("surfaces built from engine data (option frames, run cards, holds, errors) go through the guard", () => {
    const leaky = { letter: "A", branch: "inspa/late-a", summary: "Merged into main" };
    const run = { agent: "Claude Code", file: "InvoiceTable.tsx", step: 1, steps: 2, target: "the branch" };
    for (const depth of ["draft", "repo"] as const) {
      const s = shellDepth(depth);
      const h = optionFrameHeader(s, leaky);
      const lines = [
        h.title,
        h.meta ?? "",
        h.note ?? "",
        runCardLine(s, run),
        holdChipLine(s, run),
        shellLine(s, "Push failed: rebase first", "That didn't work"),
      ];
      for (const line of lines) expect(gitWordsIn(line), `${depth}: ${line}`).toEqual([]);
    }
    const ship = shellDepth("repo+code");
    expect(optionFrameHeader(ship, leaky).meta).toBe("inspa/late-a");
  });

  it("cover the same things at every depth", () => {
    const shape = (v: unknown): unknown =>
      Array.isArray(v) ? "list" : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v;
    expect(shape(SHELL_WORDS.draft)).toEqual(shape(SHELL_WORDS.repo));
    expect(shape(SHELL_WORDS.repo)).toEqual(shape(SHELL_WORDS["repo+code"]));
  });
});
