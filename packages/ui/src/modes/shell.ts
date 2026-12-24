/**
 * Matches a git word as a whole word (any case and the usual endings), refs and branch names, and "main" where it is
 * the branch. Product words that only share a git word stay out: "push notifications", "Repository settings", "diff
 * view", "the main menu".
 */
const GIT_WORD = new RegExp(
  [
    String.raw`\b(?:git|commit(?:s|ted|ting)?|branch(?:es|ed|ing)?|merg(?:e|es|ed|ing)|rebas(?:e|es|ed|ing)|cherry-pick(?:s|ed|ing)?|pull[- ]requests?|checkouts?|checked out|stash(?:es|ed|ing)?|revert(?:s|ed|ing)?|worktrees?|repos?)\b`,
    String.raw`\bpush(?:es|ed|ing)?\b(?!\s+notifications?\b)`,
    String.raw`\bdiffs?\b(?!\s+view\b)`,
    String.raw`\brepositor(?:y|ies)\b(?!\s+settings\b)`,
    // A ref: origin/main, refs/inspa/sessions/… (without the full stop or comma after it).
    String.raw`\b(?:origin|refs)/[\w./-]*[\w-]`,
    // An inspa branch name: inspa/late-a (but not the inspa/drafts/ folder).
    String.raw`\binspa/(?!drafts/)[a-z0-9][\w.-]*\b`,
  ].join("|"),
  "gi",
);
/**
 * "main" as the branch, lowercase only ("Switch to Main" is a page called Main): after a word that puts it on the
 * history ("on main", "into main", "behind main") at the end of a phrase ("Reset to main…" too), or before a commit
 * ("main @ a1c3f9e"). "The main menu" is not.
 */
const MAIN_WORD = new RegExp(
  [
    String.raw`(?<=\b(?:[Oo]n|[Ff]rom|[Ii]nto|[Oo]nto|[Tt]o|[Ww]ith|[Bb]ehind|[Aa]head of|[Oo]ff|[Aa]gainst)\s+)main\b(?=\s*(?:$|[.,;:!?)…]|@))`,
    String.raw`\bmain(?=\s*@\s*[0-9a-f]{4,}\b)`,
  ].join("|"),
  "g",
);
/**
 * Git words only in this case: "PR" and "HEAD" in capitals ("PR #12", "HEAD~1"; "a head start" is not), and a lone
 * lowercase "main", which is a branch name ("Main" as a heading is not).
 */
const PR_WORD = /\b(?:PRs?|HEAD)\b|^\s*main(?=\s*$)/g;

/** Every git word in `text`, in order, as written. Empty when the text is fit for any file. */
export function gitWordsIn(text: string): string[] {
  const found: { at: number; word: string }[] = [];
  for (const m of text.matchAll(GIT_WORD)) found.push({ at: m.index ?? 0, word: m[0].trim() });
  for (const m of text.matchAll(MAIN_WORD)) found.push({ at: m.index ?? 0, word: m[0] });
  for (const m of text.matchAll(PR_WORD)) found.push({ at: m.index ?? 0, word: m[0].trim() });
  return found.sort((a, b) => a.at - b.at).map((f) => f.word);
}
