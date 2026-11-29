import { describe, expect, it } from "vitest";
import { FILE_DEPTHS } from "./fileDepth.js";
import { SHELL_WORDS, shellShow } from "./parts.js";
import {
  DRAFT_FAILURE,
  PLAIN_WORDS,
  SHELL_PLACEHOLDER,
  failedStep,
  gitWordsIn,
  holdChipLine,
  optionFrameHeader,
  runCardLine,
  shellDepth,
  shellLine,
} from "./shell.js";

// `simple` is a draft file; `pro` is a repo file with "I ship code" on (the only depth with git words).
const simple = shellDepth("draft");
const repo = shellDepth("repo");
const pro = shellDepth("repo+code");

describe("shellDepth (SY-3: depth follows the file)", () => {
  it("a draft file: the design set with Layers, no code or git words, one result, Make it real, one fix tried", () => {
    expect(simple).toEqual({
      depth: "draft",
      layers: true,
      terminal: false,
      diff: false,
      filePaths: false,
      tokenNames: false,
      gitWords: false,
      defaultOptions: 1,
      leaving: { kind: "make-it-real", label: "Make it real" },
      placeholder: SHELL_PLACEHOLDER.draft,
      show: shellShow("draft"),
      words: SHELL_WORDS.draft,
      autoFix: true,
    });
  });

  it("a repo file adds the code features and Send to dev, still with no git words or terminal", () => {
    expect(repo).toMatchObject({ layers: true, diff: true, filePaths: true, tokenNames: true, gitWords: false, terminal: false, defaultOptions: 1 });
    expect(repo.leaving).toEqual({ kind: "send-to-dev", label: "Send to dev" });
    expect(repo.autoFix).toBe(false);
  });

  it('"I ship code" adds git words, Open pull request and Push, and the terminal', () => {
    expect(pro).toMatchObject({ gitWords: true, terminal: true, diff: true, filePaths: true, defaultOptions: 1 });
    expect(pro.leaving).toEqual({ kind: "pull-request", label: "Open pull request", push: "Push" });
    expect(pro.placeholder).toBe("Describe a change");
  });

  it("one result by default in every file (Decisions › Defaults, P1-9)", () => {
    for (const d of FILE_DEPTHS) expect(shellDepth(d).defaultOptions).toBe(1);
  });

  it("is plain data the host can pass across the package line", () => {
    for (const d of FILE_DEPTHS) expect(JSON.parse(JSON.stringify(shellDepth(d)))).toEqual(shellDepth(d));
  });

  it('without "I ship code", none of the shell\'s own words is a git word', () => {
    for (const d of ["draft", "repo"] as const) {
      const s = shellDepth(d);
      for (const text of [s.leaving.label, s.placeholder]) expect(gitWordsIn(text), `${d}: ${text}`).toEqual([]);
    }
  });
});

describe("failedStep (E11 RN-10, E04 FR-8)", () => {
  const step = {
    error: "TypeError: Cannot read properties of undefined (reading 'map')\n    at InvoiceTable (src/InvoiceTable.tsx:14:9)",
    file: "src/InvoiceTable.tsx:14",
  };

  it("a draft tries one fix by itself, with the error attached", () => {
    const first = failedStep(simple, { ...step, fixesTried: 0 });
    expect(first.kind).toBe("retry");
    expect(first.kind === "retry" && first.prompt).toContain("TypeError: Cannot read properties of undefined");
  });

  it("a draft whose fix failed too says a plain sentence and offers Undo, with no stack trace", () => {
    const after = failedStep(simple, { ...step, fixesTried: 1 });
    expect(after).toEqual({ kind: "show", text: DRAFT_FAILURE, actions: ["Undo"] });
    expect(JSON.stringify(after)).not.toMatch(/TypeError|InvoiceTable|\.tsx/);
    expect(gitWordsIn(DRAFT_FAILURE)).toEqual([]);
  });

  it("a repo file shows the error, the file and Fix it, and never retries by itself", () => {
    for (const s of [repo, pro]) {
      expect(failedStep(s, { ...step, fixesTried: 0 })).toEqual({
        kind: "show",
        text: "TypeError: Cannot read properties of undefined (reading 'map')",
        detail: step.error,
        file: "src/InvoiceTable.tsx:14",
        actions: ["Fix it", "Undo"],
      });
    }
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

  it("knows every word it has a plain word for, and none of the plain words is a git word", () => {
    for (const [git, plain] of Object.entries(PLAIN_WORDS)) {
      expect(gitWordsIn(git), git).toEqual([git]);
      expect(gitWordsIn(plain), plain).toEqual([]);
    }
  });

  it("says Send to dev, Changes and Version (Decisions › No git words)", () => {
    expect([PLAIN_WORDS["pull request"], PLAIN_WORDS.PR, PLAIN_WORDS.push, PLAIN_WORDS.diff, PLAIN_WORDS.git]).toEqual([
      "Send to dev",
      "Send to dev",
      "Send to dev",
      "Changes",
      "Version",
    ]);
    expect([PLAIN_WORDS.branch, PLAIN_WORDS.merge]).toEqual(["take", "keep"]);
  });
});

describe("shellLine", () => {
  it('"I ship code" shows the line as it is', () => {
    expect(shellLine(pro, "Committing to inspa/late-a", "Writing take A")).toBe("Committing to inspa/late-a");
  });
  it("a draft or repo file swaps a line with git words for the plain one", () => {
    expect(shellLine(repo, "Committing to inspa/late-a", "Writing take A")).toBe("Writing take A");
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
