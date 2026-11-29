/**
 * The words of the way out, by file depth (#722; master doc › Decisions › "Files, not modes", "Send to dev", "No git
 * words", "Words"; MODE-Drafts, "What each depth shows": Leaving). Every depth opens the same hand-off sheet.
 *
 * - **draft**: Send to dev, in the plainest words; names no branch, pull request or file. "Make it real" is not this
 *   sheet's word: it means only linking a draft to a repo (FR-19, `linkDraftToRepo`; Decisions › Words). This sheet sends
 *   changes to a developer, which is Send to dev at every depth without "I ship code".
 * - **repo**: Send to dev, in plain words: a developer gets a link to the changes ("One branch and a draft PR…" and
 *   "Branch pushed" are gone, Decisions › No git words).
 * - **repo+code** ("I ship code" on): Open pull request and Push, and the git words that go with them.
 *
 * `leavingCopy` takes a `FileDepth`. It still takes the classic shell's `DepthFlags["leaving"]` ("make-it-real" is a
 * draft, "hand-off" a repo file) until the classic sheet passes its file depth (#312). The flag's value keeps its old
 * name; the words it gets do not say "Make it real".
 */
import type { DepthFlags } from "./depth.js";
import { isFileDepth, type FileDepth } from "./fileDepth.js";

/** How a finished hand-off ended: a pull request opened, the branch pushed with the PR one click away, or kept here. */
export type LeavingOutcome = "pr" | "pushed" | "kept";
export const LEAVING_OUTCOMES: readonly LeavingOutcome[] = ["pr", "pushed", "kept"];

export interface LeavingCopy {
  /** The sheet's accessible name. */
  dialogLabel: string;
  /** The sheet's heading before it is sent, for `count` ticked changes. */
  title(count: number): string;
  /** The heading once it is done. */
  doneTitle(outcome: LeavingOutcome): string;
  /** The sticker on a result whose pull request opened. */
  sticker: string;
  /** The line under the heading: what sending does. */
  note: string;
  /** The send button, and its label while sending. */
  submit: string;
  pending: string;
}

const changes = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;

const COPY: Readonly<Record<FileDepth, LeavingCopy>> = {
  draft: {
    dialogLabel: "Send to dev",
    title: (n) => `Send ${changes(n)} to dev`,
    doneTitle: (o) => (o === "pr" ? "Sent for review" : o === "pushed" ? "One click left" : "Almost there"),
    sticker: "Sent",
    note: "A developer gets every ticked change to review and build. Your screens and this session stay as they are.",
    submit: "Send to dev",
    pending: "Sending…",
  },
  repo: {
    dialogLabel: "Send to dev",
    title: (n) => `Send ${changes(n)} to dev`,
    doneTitle: (o) => (o === "pr" ? "Sent to dev" : o === "pushed" ? "One click left" : "Saved here"),
    sticker: "Sent to dev",
    note: "A developer gets a link to every ticked change, with before and after and the checks. Your files and the session stay as they are.",
    submit: "Send to dev",
    pending: "Sending…",
  },
  "repo+code": {
    dialogLabel: "Open pull request",
    title: (n) => `Open a pull request with ${changes(n)}`,
    doneTitle: (o) => (o === "pr" ? "Pull request opened" : o === "pushed" ? "Branch pushed" : "Kept on the branch"),
    sticker: "PR opened",
    note: "One branch and a draft pull request with every ticked step. Your files and the session stay as they are.",
    submit: "Open pull request",
    pending: "Opening…",
  },
};

/** The classic shell's `DepthFlags["leaving"]` as a file depth: "make-it-real" is a draft's, "hand-off" a repo file's. */
const LEGACY: Readonly<Record<DepthFlags["leaving"], FileDepth>> = { "make-it-real": "draft", "hand-off": "repo" };

/** The sheet's words for a file at `depth` (`fileDepth`), or for the classic shell's leaving flag. */
export function leavingCopy(depth: FileDepth | DepthFlags["leaving"]): LeavingCopy {
  return COPY[isFileDepth(depth) ? depth : LEGACY[depth]];
}
