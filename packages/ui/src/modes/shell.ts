/**
 * Simple mode on the new shell (#315; master doc › E00 Editor overhaul, "Who builds what": drafts builds "Simple mode
 * on the new shell: no Layers, no terminal, no git words").
 *
 * The new shell (`@inspa/editor`, behind Settings › New editor) is four islands, free frames and run cards. It holds no
 * project state and must not import `@inspa/ui` (the host imports it), so Simple mode reaches it as plain data: the
 * host reads the person's depth (`depthStore`), calls `shellDepth(depth)` and passes the result to the shell, which
 * shows or hides its parts by these flags and words. Nothing here forks a Simple screen from a Pro one.
 *
 * What Simple hides on the new shell:
 * - **Layers**: the Screens panel never grows a layers tree when a screen is focused (E00 legend 3).
 * - **Terminal**: the run inspector has no "Show terminal" (C05: "Show terminal (Pro)").
 * - **Git words**: no branch names on option frames (C06's "inspa/late-a", "main"), no file names in run cards (C05's
 *   "InvoiceTable.tsx"), and any line that still says commit, branch, merge, push or pull request is replaced by a
 *   plain one (`shellLine`). Simple says take, keep and share instead (`SIMPLE_WORDS`).
 *
 * Part by part (master doc › E14 SY-3), `shellDepth(depth).show` says which of the shell's parts this depth shows, by
 * E02 component ID, and `.words` gives each part's words at this depth; both come from the one table in parts.ts.
 */
import { depthFlags, type Depth } from "./depth.js";
import { SHELL_WORDS, shellShow, type ShellPartId, type ShellWords } from "./parts.js";

/** What the new shell shows at one depth. Plain data, so the host can hand it to `@inspa/editor` as a prop. */
export interface ShellDepth {
  depth: Depth;
  /** Layers inside the Screens panel when one screen is focused. */
  layers: boolean;
  /** "Show terminal" in the run inspector: opt-in, Pro only. */
  terminal: boolean;
  /** Code diffs (a step's file changes) in the inspector and History. */
  diff: boolean;
  /** File names and lines on run cards, the agent chip and the omnibar chip (`InvoiceTable.tsx`, `A.tsx:14`). */
  filePaths: boolean;
  /** Token names in the inspector (`danger-soft`); Simple shows the swatch and what it does ("fill"). */
  tokenNames: boolean;
  /** Git words anywhere in the shell: branch names on option frames, commit, merge, push, pull request. */
  gitWords: boolean;
  /** How many takes the command bar asks for by default (its ×3 chip starts on in Simple). */
  defaultOptions: 1 | 3;
  /** The people island's primary button: Simple's "Make it real", Pro's "Hand off". Both open the hand-off sheet. */
  leaving: { kind: "make-it-real" | "hand-off"; label: string };
  /** The command bar's empty prompt. */
  placeholder: string;
  /**
   * SY-3, part by part: whether this depth shows each part of the shell, by its E02 ID (`show["PN-4"]` is Layers).
   * The same keys at both depths; only the values differ (`shellParts` in parts.ts has the ordered table).
   */
  show: Readonly<Record<ShellPartId, boolean>>;
  /** The words each part uses at this depth (Simple: "Pages", "Looks like", "Make it real", "Ready"…). */
  words: Readonly<ShellWords>;
  /** A run whose step breaks the build tries one fix by itself before it asks (E11 RN-10, E04 FR-8). Simple only. */
  autoFix: boolean;
}

const LEAVING_LABEL = { "make-it-real": "Make it real", "hand-off": "Hand off" } as const;

/** The command bar's empty prompt per depth (master doc › MODE Drafts, the switch; E00 anatomy). */
export const SHELL_PLACEHOLDER: Readonly<Record<Depth, string>> = {
  simple: "Describe what you want, drop a picture, or sketch",
  pro: "Describe a change",
};

/** The new shell's parts at `depth`, built on the same flags as the classic editor (`depthFlags`). */
export function shellDepth(depth: Depth): ShellDepth {
  const f = depthFlags(depth);
  return {
    depth,
    layers: f.layers,
    terminal: f.terminal,
    diff: f.diff,
    filePaths: f.filePaths,
    tokenNames: f.tokenNames,
    gitWords: depth === "pro",
    defaultOptions: f.defaultOptions,
    leaving: { kind: f.leaving, label: LEAVING_LABEL[f.leaving] },
    placeholder: SHELL_PLACEHOLDER[depth],
    show: shellShow(depth),
    words: SHELL_WORDS[depth],
    autoFix: depth === "simple",
  };
}

/**
 * The git words Simple never shows, and the plain word Simple uses for the same thing. Take, keep and share carry
 * most of it: an option's branch is a take, landing it is keeping it, and pushing it is sharing it.
 */
export const SIMPLE_WORDS: Readonly<Record<string, string>> = {
  branch: "take",
  worktree: "take",
  merge: "keep",
  "cherry-pick": "keep",
  commit: "step",
  push: "share",
  "pull request": "Make it real",
  PR: "Make it real",
  checkout: "go back",
  revert: "undo",
  rebase: "bring up to date",
  stash: "set aside",
  diff: "changes",
  repo: "project",
  git: "history",
};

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

/** Every git word in `text`, in order, as written. Empty when the text is fit for Simple. */
export function gitWordsIn(text: string): string[] {
  const found: { at: number; word: string }[] = [];
  for (const m of text.matchAll(GIT_WORD)) found.push({ at: m.index ?? 0, word: m[0].trim() });
  for (const m of text.matchAll(MAIN_WORD)) found.push({ at: m.index ?? 0, word: m[0] });
  for (const m of text.matchAll(PR_WORD)) found.push({ at: m.index ?? 0, word: m[0].trim() });
  return found.sort((a, b) => a.at - b.at).map((f) => f.word);
}

/**
 * A line the shell is about to show (an agent's status, a step's label, an error) at `shell`'s depth. Pro shows it as
 * it is. Simple shows it only when it has no git words; otherwise it shows `plain`, the same news in Simple's words.
 */
export function shellLine(shell: Pick<ShellDepth, "gitWords">, text: string, plain: string): string {
  if (shell.gitWords) return text;
  return gitWordsIn(text).length === 0 ? text : plain;
}

/** One option frame's header in C06: the original, or a take with its letter, branch and one-line summary. */
export interface OptionFrame {
  /** The take's letter ("A"); absent for the original, which is what ships today. */
  letter?: string;
  /** The git branch the take lives on ("inspa/late-a"; "main" for the original). */
  branch?: string;
  /** What the take does, in a few words ("Red row tint, late badge on detail"), or "Writing…" while it is written. */
  summary?: string;
}

export interface OptionFrameHeader {
  /** Bold, first: "Original", "A" in Pro, "Take A" in Simple. */
  title: string;
  /** Mono, after the title: the branch, in Pro only. */
  meta?: string;
  /** Muted, last: the summary ("What ships today" for the original). */
  note?: string;
}

/** The header over an option frame. Simple drops the branch and names the take: "Take A", not "A · inspa/late-a". */
export function optionFrameHeader(shell: Pick<ShellDepth, "gitWords">, frame: OptionFrame): OptionFrameHeader {
  const original = frame.letter === undefined;
  const title = original ? "Original" : shell.gitWords ? frame.letter! : `Take ${frame.letter}`;
  const note = original ? (frame.summary ?? "What ships today") : frame.summary;
  const header: OptionFrameHeader = { title };
  if (shell.gitWords && frame.branch) header.meta = frame.branch;
  if (note !== undefined) header.note = shell.gitWords ? note : shellLine(shell, note, "");
  if (header.note === "") delete header.note;
  return header;
}

/** A run card's second line in C05: the agent, the file it is in, and how far along the plan it is. */
export interface RunLine {
  agent: string;
  /** The file the agent is in ("InvoiceTable.tsx"), when it is in one. */
  file?: string;
  step?: number;
  steps?: number;
}

/** "Claude Code · InvoiceTable.tsx · step 2 of 3" in Pro; "Claude Code · step 2 of 3" in Simple (no file names). */
export function runCardLine(shell: Pick<ShellDepth, "filePaths">, run: RunLine): string {
  const parts = [run.agent];
  if (shell.filePaths && run.file) parts.push(run.file);
  if (run.step !== undefined && run.steps !== undefined) parts.push(`step ${run.step} of ${run.steps}`);
  return parts.join(" · ");
}

/** The chip on a canvas hold (E11 RN-4, C05's agent chip): who is working on what. */
export interface HoldChip extends RunLine {
  /** What the run holds, in plain words ("the table"), for Simple. */
  target?: string;
}

/**
 * "Claude Code · InvoiceTable.tsx · step 2 of 3" in Pro; "Working on the table" in Simple, with no agent, file or step
 * (RN-4's Simple column). Simple says "Working…" when it has no plain target, or the target talks git.
 */
export function holdChipLine(shell: Pick<ShellDepth, "filePaths" | "gitWords" | "words">, run: HoldChip): string {
  if (shell.filePaths) return runCardLine(shell, run);
  const working = shell.words.runs.working;
  return run.target ? shellLine(shell, `Working on ${run.target}`, working) : working;
}
