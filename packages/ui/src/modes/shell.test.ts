import { describe, expect, it } from "vitest";
import { depthFlags } from "./depth.js";
import { SHELL_WORDS, shellShow } from "./parts.js";
import { SHELL_PLACEHOLDER, SIMPLE_WORDS, gitWordsIn, holdChipLine, optionFrameHeader, runCardLine, shellDepth, shellLine } from "./shell.js";

const simple = shellDepth("simple");
const pro = shellDepth("pro");

describe("shellDepth", () => {
  it("Simple on the new shell: no Layers, no terminal, no git words, ×3, Make it real", () => {
    expect(simple).toEqual({
      depth: "simple",
      layers: false,
      terminal: false,
      diff: false,
      filePaths: false,
      tokenNames: false,
      gitWords: false,
      defaultOptions: 3,
      leaving: { kind: "make-it-real", label: "Make it real" },
      placeholder: SHELL_PLACEHOLDER.simple,
      show: shellShow("simple"),
      words: SHELL_WORDS.simple,
      autoFix: true,
    });
    expect(pro.autoFix).toBe(false);
  });

  it("Pro shows the machinery: Layers, terminal, git words, one result, Hand off", () => {
    expect(pro).toMatchObject({ layers: true, terminal: true, diff: true, filePaths: true, tokenNames: true, gitWords: true, defaultOptions: 1 });
    expect(pro.leaving).toEqual({ kind: "hand-off", label: "Hand off" });
    expect(pro.placeholder).toBe("Describe a change");
  });

  it("agrees with the classic editor's flags, so switching shells never changes what a depth hides", () => {
    for (const d of ["simple", "pro"] as const) {
      const f = depthFlags(d);
      const s = shellDepth(d);
      expect([s.layers, s.terminal, s.diff, s.filePaths, s.tokenNames, s.defaultOptions, s.leaving.kind]).toEqual([
        f.layers,
        f.terminal,
        f.diff,
        f.filePaths,
        f.tokenNames,
        f.defaultOptions,
        f.leaving,
      ]);
    }
  });

  it("is plain data the host can pass across the package line", () => {
    expect(JSON.parse(JSON.stringify(simple))).toEqual(simple);
  });
});

describe("gitWordsIn", () => {
  it.each([
    ["Committed to inspa/late-a", ["Committed", "inspa/late-a"]],
    ["Merging the branch", ["Merging", "branch"]],
    ["Open a pull request", ["pull request"]],
    ["PR #12 is ready", ["PR"]],
    ["Rebased onto origin/main", ["Rebased", "origin/main"]],
    ["Saved on refs/inspa/sessions/abc", ["refs/inspa/sessions/abc"]],
    ["Pushed, then checkout HEAD", ["Pushed", "checkout", "HEAD"]],
    ["Stashed your work in a worktree", ["Stashed", "worktree"]],
    ["See the diff in the repo", ["diff", "repo"]],
    // QA on #347: the guard missed these.
    ["You checked out an older step", ["checked out"]],
    ["Open a pull-request", ["pull-request"]],
    ["Catch up with main", ["main"]],
    ["Started from main @ a1c3f9e", ["main"]],
    ["Merged into main.", ["Merged", "main"]],
    ["main", ["main"]],
    ["Rebased onto origin/main.", ["Rebased", "origin/main"]],
    ["Saved on refs/inspa/sessions/abc, then", ["refs/inspa/sessions/abc"]],
    ["Push notifications are pushed", ["pushed"]],
    // QA on #421: E07 SH-11's "Reset to main…" ends on an ellipsis.
    ["Reset to main…", ["main"]],
    ["Behind main.", ["main"]],
    ["Open the diff viewer", ["diff"]],
  ])("finds the git words in %j", (text, words) => {
    expect(gitWordsIn(text)).toEqual(words);
  });

  it.each([
    "Make late invoices obvious across the flow",
    "Take B · big preview, one button",
    "Keep the mix",
    "Share a link",
    "12 steps",
    "inspa menu",
    "Get a head start on the frame header",
    "Saved in inspa/drafts/welcome",
    "Digit spacing, emerge, prune, GitHub sign-in",
    "approve this approach",
    // QA on #347: product words that only share a git word.
    "Turn on push notifications",
    "Repository settings",
    "Switch to the diff view",
    "Back to the main menu",
    "The main screen of the app",
    "Main",
    "Check out the new header",
    // QA on #421: a page called Main is not the branch.
    "Switch to Main",
    "Click on Main.",
    "Go to Main.",
  ])("leaves %j alone", (text) => {
    expect(gitWordsIn(text)).toEqual([]);
  });

  it("knows every word it has a Simple word for, and none of the Simple words is a git word", () => {
    for (const [git, plain] of Object.entries(SIMPLE_WORDS)) {
      expect(gitWordsIn(git), git).toEqual([git]);
      expect(gitWordsIn(plain), plain).toEqual([]);
    }
  });

  it("says take, keep and share for branch, merge and push", () => {
    expect([SIMPLE_WORDS.branch, SIMPLE_WORDS.merge, SIMPLE_WORDS.push]).toEqual(["take", "keep", "share"]);
  });
});

describe("shellLine", () => {
  it("Pro shows the line as it is", () => {
    expect(shellLine(pro, "Committing to inspa/late-a", "Writing take A")).toBe("Committing to inspa/late-a");
  });
  it("Simple swaps a line with git words for the plain one", () => {
    expect(shellLine(simple, "Committing to inspa/late-a", "Writing take A")).toBe("Writing take A");
  });
  it("Simple keeps a line that is already plain", () => {
    expect(shellLine(simple, "Bold the amount on overdue rows", "Working")).toBe("Bold the amount on overdue rows");
  });
});

describe("optionFrameHeader (C06)", () => {
  it("Pro: the letter, its branch and the summary", () => {
    expect(optionFrameHeader(pro, { letter: "A", branch: "inspa/late-a", summary: "Red row tint, late badge on detail" })).toEqual({
      title: "A",
      meta: "inspa/late-a",
      note: "Red row tint, late badge on detail",
    });
    expect(optionFrameHeader(pro, { branch: "main" })).toEqual({ title: "Original", meta: "main", note: "What ships today" });
  });

  it("Simple: Take A and the summary, never the branch", () => {
    expect(optionFrameHeader(simple, { letter: "A", branch: "inspa/late-a", summary: "Red row tint, late badge on detail" })).toEqual({
      title: "Take A",
      note: "Red row tint, late badge on detail",
    });
    expect(optionFrameHeader(simple, { branch: "main" })).toEqual({ title: "Original", note: "What ships today" });
  });

  it("Simple drops a summary that talks git rather than show it", () => {
    expect(optionFrameHeader(simple, { letter: "C", branch: "inspa/late-c", summary: "Rebasing on main" })).toEqual({ title: "Take C" });
  });

  it("no Simple header carries a git word", () => {
    const frames = [
      { branch: "main" },
      { letter: "A", branch: "inspa/late-a", summary: "Writing…" },
      { letter: "B", branch: "inspa/late-b", summary: "merged into main" },
    ];
    for (const f of frames) {
      const h = optionFrameHeader(simple, f);
      expect(gitWordsIn([h.title, h.meta, h.note].filter(Boolean).join(" "))).toEqual([]);
    }
  });
});

describe("runCardLine (C05)", () => {
  const run = { agent: "Claude Code", file: "InvoiceTable.tsx", step: 2, steps: 3 };
  it("Pro names the file the agent is in", () => {
    expect(runCardLine(pro, run)).toBe("Claude Code · InvoiceTable.tsx · step 2 of 3");
  });
  it("Simple leaves the file out", () => {
    expect(runCardLine(simple, run)).toBe("Claude Code · step 2 of 3");
  });
  it("leaves out what it does not know", () => {
    expect(runCardLine(pro, { agent: "Codex" })).toBe("Codex");
  });
});

describe("holdChipLine (RN-4, C05's agent chip)", () => {
  const run = { agent: "Claude Code", file: "InvoiceTable.tsx", step: 2, steps: 3, target: "the table" };
  it("Pro: the agent, the file and the step", () => {
    expect(holdChipLine(pro, run)).toBe("Claude Code · InvoiceTable.tsx · step 2 of 3");
  });
  it("Simple: what it is working on, with no agent, file or step", () => {
    expect(holdChipLine(simple, run)).toBe("Working on the table");
  });
  it("Simple says Working… without a plain target", () => {
    expect(holdChipLine(simple, { agent: "Codex", file: "A.tsx" })).toBe("Working…");
    expect(holdChipLine(simple, { agent: "Codex", target: "inspa/late-a" })).toBe("Working…");
  });
});
