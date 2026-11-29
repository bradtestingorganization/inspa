/**
 * Depth on the new shell follows the file (#565; master doc › Decisions › "Files, not modes", "No git words", "Send to
 * dev", 29 Nov; E14 › SY-3). There is no Simple/Pro switch.
 *
 * The new shell (`@inspa/editor`, behind Settings › New editor) holds no project state and must not import `@inspa/ui`
 * (the host imports it), so depth reaches it as plain data: the host knows whether the canvas is linked to a repo and
 * reads the person's "I ship code" setting (`shipsCodeStore`), calls `shellDepth(fileDepth({ repoLinked, shipsCode }))`
 * and passes the result to the shell, which shows or hides its parts by these flags and words. Nothing forks a second
 * set of screens.
 *
 * - **Draft file**: frames, Pages, Layers, the Library (wireframe kit), Comments, Decisions; Share and "Make it real";
 *   runs say "Checked" or "Needs a look"; a failed step tries one fix by itself, then a plain sentence and Undo.
 * - **Repo file** adds Send to dev, Changes (diffs), file/line on selection and run cards, Checks, the score.
 * - **"I ship code"** adds git words, Open pull request and Push in place of Send to dev, and the terminal on request.
 *
 * Git words (`gitWordsIn`) are never shown unless "I ship code" is on: `shellLine` swaps any line that has them for
 * the same news in plain words (`PLAIN_WORDS`).
 */
import { DEFAULT_OPTIONS, hasCode, showsGit, type FileDepth } from "./fileDepth.js";
import { SHELL_WORDS, shellShow, type ShellPartId, type ShellWords } from "./parts.js";

/** What the new shell shows for one file. Plain data, so the host can hand it to `@inspa/editor` as a prop. */
export interface ShellDepth {
  depth: FileDepth;
  /** Layers inside the Screens panel when one screen is focused: in every file (29 Nov). */
  layers: boolean;
  /** "Show terminal" in the run inspector: on request, "I ship code" only. */
  terminal: boolean;
  /** Changes: a step's file changes in the inspector and History. Repo files only. */
  diff: boolean;
  /** File names and lines on run cards, the agent chip, the selection and the omnibar chip. Repo files only. */
  filePaths: boolean;
  /** Token names in the inspector (`danger-soft`); a draft shows the swatch and what it does ("fill"). */
  tokenNames: boolean;
  /** Git words anywhere in the shell: branch names, commit, merge, push, pull request. "I ship code" only. */
  gitWords: boolean;
  /** How many results a prompt asks for by default: one in every file (Decisions › Defaults); ×3 is a tap away. */
  defaultOptions: 1;
  /**
   * The people island's primary button (SH-17): "Make it real" in a draft (link it to a repo), "Send to dev" in a repo
   * file, "Open pull request" with "I ship code" (and `push`, "Push", beside it).
   */
  leaving: { kind: "make-it-real" | "send-to-dev" | "pull-request"; label: string; push?: string };
  /** The command bar's empty prompt. */
  placeholder: string;
  /** SY-3, part by part: whether this file shows each part of the shell, by its E02 ID (`show["PN-4"]` is Layers). */
  show: Readonly<Record<ShellPartId, boolean>>;
  /** The words each part uses at this depth (a draft: "Pages", "Looks like", "Make it real", "Ready"…). */
  words: Readonly<ShellWords>;
  /** A failed step tries one fix by itself, with the error attached, before it asks (E11 RN-10, E04 FR-8). Drafts. */
  autoFix: boolean;
}

/** The command bar's empty prompt per file depth (master doc › MODE Drafts; E00 anatomy). */
export const SHELL_PLACEHOLDER: Readonly<Record<FileDepth, string>> = {
  draft: "Describe what you want, drop a picture, or sketch",
  repo: "Describe a change",
  "repo+code": "Describe a change",
};

const LEAVING: Readonly<Record<FileDepth, ShellDepth["leaving"]>> = {
  draft: { kind: "make-it-real", label: "Make it real" },
  repo: { kind: "send-to-dev", label: "Send to dev" },
  "repo+code": { kind: "pull-request", label: "Open pull request", push: "Push" },
};

/** The new shell's parts for a file at `depth` (`fileDepth`). */
export function shellDepth(depth: FileDepth): ShellDepth {
  const code = hasCode(depth);
  return {
    depth,
    layers: true,
    terminal: showsGit(depth),
    diff: code,
    filePaths: code,
    tokenNames: code,
    gitWords: showsGit(depth),
    defaultOptions: DEFAULT_OPTIONS,
    leaving: { ...LEAVING[depth] },
    placeholder: SHELL_PLACEHOLDER[depth],
    show: shellShow(depth),
    words: SHELL_WORDS[depth],
    autoFix: depth === "draft",
  };
}

/**
 * A failed agent step, as the shell shows it (E11 RN-10, E04 FR-8). A draft file tries one fix by itself with the
 * error attached first; if that fails too, it says a plain sentence and offers Undo, with no stack trace. A repo file
 * shows the error, the file and Fix it.
 */
export interface FailedStep {
  /** The error as the engine reported it (a stack, a compiler line). */
  error: string;
  /** The file the error is in, when known. */
  file?: string;
  /** How many automatic fixes this step already had. */
  fixesTried: number;
}

export type FailureAction =
  | { kind: "retry"; prompt: string }
  | { kind: "show"; text: string; detail?: string; file?: string; actions: readonly ("Undo" | "Fix it")[] };

/** The sentence a draft shows when a step still fails after its one fix. */
export const DRAFT_FAILURE = "That change didn't work, so nothing was kept. Undo, or try saying it another way.";

/** What the shell does with a failed step: retry once by itself in a draft, else show the failure for this file. */
export function failedStep(shell: Pick<ShellDepth, "autoFix" | "filePaths">, step: FailedStep): FailureAction {
  if (shell.autoFix && step.fixesTried < 1) {
    return { kind: "retry", prompt: `The last step failed with this error. Fix it, changing as little as you can.\n\n${step.error}` };
  }
  if (!shell.filePaths) return { kind: "show", text: DRAFT_FAILURE, actions: ["Undo"] };
  const firstLine = step.error.split("\n").find((l) => l.trim() !== "") ?? step.error;
  const shown: FailureAction = { kind: "show", text: firstLine.trim(), detail: step.error, actions: ["Fix it", "Undo"] };
  if (step.file) shown.file = step.file;
  return shown;
}

/**
 * The git words the app never shows unless "I ship code" is on, and the plain word it uses for the same thing
 * (Decisions › No git words: Send to dev, Changes, Version, Link to a repo). Take, keep and share carry most of it.
 */
export const PLAIN_WORDS: Readonly<Record<string, string>> = {
  branch: "take",
  worktree: "take",
  merge: "keep",
  "cherry-pick": "keep",
  commit: "step",
  push: "Send to dev",
  "pull request": "Send to dev",
  PR: "Send to dev",
  checkout: "go back",
  revert: "undo",
  rebase: "bring up to date",
  stash: "set aside",
  diff: "Changes",
  repo: "project",
  git: "Version",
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

/** Every git word in `text`, in order, as written. Empty when the text is fit for any file. */
export function gitWordsIn(text: string): string[] {
  const found: { at: number; word: string }[] = [];
  for (const m of text.matchAll(GIT_WORD)) found.push({ at: m.index ?? 0, word: m[0].trim() });
  for (const m of text.matchAll(MAIN_WORD)) found.push({ at: m.index ?? 0, word: m[0] });
  for (const m of text.matchAll(PR_WORD)) found.push({ at: m.index ?? 0, word: m[0].trim() });
  return found.sort((a, b) => a.at - b.at).map((f) => f.word);
}

/**
 * A line the shell is about to show (an agent's status, a step's label, an error) at `shell`'s depth. With "I ship
 * code" on it shows as it is. Otherwise it shows only when it has no git words; else `plain`, the same news in plain
 * words.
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
  /** Bold, first: "Original", "A" with "I ship code", "Take A" otherwise. */
  title: string;
  /** Mono, after the title: the branch, with "I ship code" only. */
  meta?: string;
  /** Muted, last: the summary ("What ships today" for the original). */
  note?: string;
}

/** The header over an option frame. Without "I ship code" it drops the branch and names the take: "Take A". */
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

/** "Claude Code · InvoiceTable.tsx · step 2 of 3" in a repo file; "Claude Code · step 2 of 3" in a draft. */
export function runCardLine(shell: Pick<ShellDepth, "filePaths">, run: RunLine): string {
  const parts = [run.agent];
  if (shell.filePaths && run.file) parts.push(run.file);
  if (run.step !== undefined && run.steps !== undefined) parts.push(`step ${run.step} of ${run.steps}`);
  return parts.join(" · ");
}

/** The chip on a canvas hold (E11 RN-4, C05's agent chip): who is working on what. */
export interface HoldChip extends RunLine {
  /** What the run holds, in plain words ("the table"), for a draft. */
  target?: string;
}

/**
 * "Claude Code · InvoiceTable.tsx · step 2 of 3" in a repo file; "Working on the table" in a draft, with no agent,
 * file or step (RN-4's draft column). A draft says "Working…" when it has no plain target, or the target talks git.
 */
export function holdChipLine(shell: Pick<ShellDepth, "filePaths" | "gitWords" | "words">, run: HoldChip): string {
  if (shell.filePaths) return runCardLine(shell, run);
  const working = shell.words.runs.working;
  return run.target ? shellLine(shell, `Working on ${run.target}`, working) : working;
}
