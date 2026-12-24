/**
 * What reviewers wrote on the open design's pull request (`GET /api/session/reviews`, fed by the host), and where each
 * comment stands: a fix that is going, one that is in the design, one the pull request has.
 */
import type { ReviewComment, Reviews } from "@inspa/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { isLive, needsYou, type Run } from "../runs/store.js";

/** What can be done about the comments. */
export interface ReviewCommands {
  /** Asks the agent to fix it. The pull request gets the fix once it is made, unless it is to be looked at first. */
  ask(c: ReviewComment, about: string): void;
  /** Sends what is fixed, and whatever else is new in the design. */
  send(): Promise<void>;
}

export interface ReviewsState extends Reviews {
  /** The pull request is being updated. */
  sending: boolean;
  /** Why it wasn't. */
  failed: string | null;
}

export const NO_REVIEWS: ReviewsState = { pr: null, comments: [], others: 0, sending: false, failed: null };

/** One per window, like the toasts: the host writes it and the chat reads it. */
export const reviews = createStore<ReviewsState>(() => NO_REVIEWS);
export const useReviews = <U>(selector: (s: ReviewsState) => U): U => useStore(reviews, selector);

export type Standing = "open" | "waiting" | "working" | "needs" | "failed" | "unchanged" | "changed" | "sent";

/** Where a comment stands, from the design and the newest run that was asked to fix it. */
export function standingOf(c: ReviewComment, runs: readonly Run[]): { is: Standing; run?: Run } {
  const run = runs.filter((r) => r.review?.id === c.id).at(-1);
  if (run) {
    if (needsYou(run)) return { is: "needs", run };
    if (run.state === "queued") return { is: "waiting", run };
    // Landed, and the step isn't read yet.
    if (isLive(run) || (run.state === "landed" && run.stepN !== undefined && !c.fix && run.endedAt! > Date.now() - 10_000)) return { is: "working", run };
  }
  if (c.fix) return { is: c.fix, ...(run ? { run } : {}) };
  if (run?.state === "failed") return { is: "failed", run };
  // A reply that came after the run is new.
  if (run?.state === "landed" && run.stepN === undefined && Date.parse(c.at) < run.at) return { is: "unchanged", run };
  return { is: "open" };
}

const PUT_AWAY = "inspa.reviews.put-away";

/** Comments the person put away, until someone replies. */
export function putAway(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(PUT_AWAY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}
export const keyOf = (c: ReviewComment) => `${c.id} ${c.at}`;
export function savePutAway(keys: ReadonlySet<string>): void {
  try {
    localStorage.setItem(PUT_AWAY, JSON.stringify([...keys].slice(-500)));
  } catch {
    // Blocked storage: they are back after a reload.
  }
}
