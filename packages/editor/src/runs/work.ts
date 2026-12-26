/**
 * The one line that says what an agent is doing now: its newest step in plain words, and while that step goes on, a few
 * more words in turn, so the line never looks stuck. Those only say that it is at work: never a page, a file or a
 * result the agent didn't name.
 */
import type { ChatMessage } from "./chats.js";
import { TRYING_FIX } from "./failure.js";
import { stepLines, type StepKind } from "./steps.js";
import type { Run } from "./store.js";

export interface Work {
  kind: StepKind | "start" | "versions" | "land" | "still";
  text: string;
}

/** What a working run does now; `steps` are its saved message's, else its own last progress line. `first`: a design is being made for it. */
export function workOf(run: Run | undefined, steps: ChatMessage["steps"] | undefined, first = false): Work {
  if (run?.stopping) return { kind: "still", text: "Stopping" };
  if (run?.state === "landing") return { kind: "land", text: "Finishing up" };
  if (run?.activity === TRYING_FIX) return { kind: "change", text: TRYING_FIX };
  if (run?.asksVersions) return { kind: "versions", text: "Making three versions" };
  const own = run?.activity && run.activity !== "Started" ? [{ activity: run.activity, at: "" }] : [];
  // The newest step alone: a line that listed them all would not fit.
  const [line] = stepLines(steps?.length ? steps.slice(-1) : own, true);
  return line ?? { kind: "start", text: first ? "Making a design for this change" : "Getting started" };
}

const MORE: Record<Work["kind"], readonly string[]> = {
  start: ["Reading your message", "Thinking it through"],
  look: ["Thinking it through", "Working out the details"],
  change: ["Working out the details", "Still on it"],
  check: ["Waiting for the result", "Still on it"],
  read: ["Thinking it through", "Working out the details"],
  use: ["Waiting for an answer", "Still on it"],
  versions: ["Trying different directions", "This takes a few minutes"],
  land: ["Putting it in place", "Nearly there"],
  still: [],
};

/** How long each wording stays, in seconds. */
export const HOLD_S = 6;

/** The words to show `quiet` seconds after the step was first said. */
export function workWords(work: Work, quiet: number): string {
  const all = [work.text, ...MORE[work.kind]];
  return all[Math.floor(Math.max(0, quiet) / HOLD_S) % all.length]!;
}

/** "8s", "1m 05s". */
export function workTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}
