/**
 * The words of the way out (master doc, MODE-Drafts, "What each depth shows": Leaving). Both depths open the same
 * hand-off sheet; Simple's says what happens in plain language (a developer gets the changes to review) and names no
 * branch, pull request or file. A repo file's says "Send to dev" (master doc › Terms retires "Hand off"; Decisions ›
 * "Send to dev", #565); its note and the pushed title keep the branch and PR until "I ship code" reaches the classic
 * sheet. The sheet reads this by `depthFlags().leaving`.
 */
import type { DepthFlags } from "./depth.js";

/** How a finished hand-off ended: a pull request opened, the branch pushed with the PR one click away, or kept here. */
export type LeavingOutcome = "pr" | "pushed" | "kept";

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

const COPY: Readonly<Record<DepthFlags["leaving"], LeavingCopy>> = {
  "make-it-real": {
    dialogLabel: "Make it real",
    title: (n) => `Make ${changes(n)} real`,
    doneTitle: (o) => (o === "pr" ? "Sent for review" : o === "pushed" ? "One click left" : "Almost there"),
    sticker: "Sent",
    note: "A developer gets every ticked change to review and build. Your screens and this session stay as they are.",
    submit: "Make it real",
    pending: "Sending…",
  },
  "hand-off": {
    dialogLabel: "Send to dev",
    title: (n) => `Send ${changes(n)} to dev`,
    doneTitle: (o) => (o === "pushed" ? "Branch pushed" : "Sent to dev"),
    sticker: "Sent to dev",
    note: "One branch and a draft PR with every ticked step. Your files and the session stay as they are.",
    submit: "Send to dev",
    pending: "Sending…",
  },
};

export function leavingCopy(leaving: DepthFlags["leaving"]): LeavingCopy {
  return COPY[leaving];
}
