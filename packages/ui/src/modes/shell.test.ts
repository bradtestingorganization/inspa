import { describe, expect, it } from "vitest";
import { gitWordsIn } from "./shell.js";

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
});
