/**
 * RN-7 (master doc › E11 Runs, Merge card): the words on a clash card. Both versions side by side, "Yours" and the other
 * one by whose it is, then Keep yours, Keep Maya's, Combine (an agent merges them) or Send back. Never "merge" or any
 * other git word (Terms, Decisions 29 Nov): the run's own version is "yours", the other is named by who made it.
 */
import type { Run } from "./store.js";

export interface ClashLabels {
  /** The heading over each version. */
  ours: string;
  theirs: string;
  /** The buttons. */
  keepOurs: string;
  keepTheirs: string;
}

/**
 * How the server names a change it can't put a person to ("the change on the page": a hand edit saved to the file), or
 * one of your own: a person's name is neither.
 */
const NOBODY = /\bchange\b|^(your|the|an?|another)\b/i;

/** The labels for run `m`'s clash card. The run is the designer's own, so its side is always "Yours". */
export function clashLabels(m: NonNullable<Run["merge"]>): ClashLabels {
  const who = m.theirs.who.trim();
  const named = who !== "" && !NOBODY.test(who);
  return {
    ours: "Yours",
    theirs: named ? `${who}'s` : "On the page now",
    keepOurs: "Keep yours",
    keepTheirs: named ? `Keep ${who}'s` : "Keep the other change",
  };
}
