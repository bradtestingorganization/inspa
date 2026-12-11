/**
 * V3-07 Used on (AU-6, #1255): the one sentence under the thumbnails that says what an edit at the current Applies to
 * will change, before you make it ("Like this changes the 3 overdue pills on Invoices only."). Pure; unit-tested in
 * usedOnSentence.test.ts.
 *
 * - Counts are the Applies to counts (appliesToModel.ts): Like this from the frame's layers tree, Everywhere from the
 *   component's uses. Unknown, the sentence names the elements without a number, never a guess.
 * - The elements are named by the component's name, as the header shows it ("the 3 StatusPills like this one").
 */
import type { AppliesTo } from "./appliesToModel.js";

export interface UsedOnFacts {
  choice: AppliesTo;
  /** The component's name, as the header shows it (StatusPill). */
  name: string;
  /** The screen the selection is on, by its readable name (Invoices); null when unknown. */
  screen: string | null;
  /** Instances like this one on the screen (the Applies to Like this count), when known. */
  likeThis?: number | undefined;
  /** The component's uses across the app (the Everywhere count), when known. */
  uses?: number | undefined;
  /** The screens an edit at this reach changes (Used on's ringed thumbnails). */
  screens: number;
}

const plural = (n: number, w: string) =>
  n === 1 ? w : /(s|x|ch|sh)$/.test(w) ? `${w}es` : `${w}s`;

export function usedOnSentence(f: UsedOnFacts): string {
  const on = f.screen ? ` on ${f.screen}` : "";
  if (f.choice === "one") return `This one changes only this ${f.name}${on}.`;
  if (f.choice === "like") {
    const n = f.likeThis;
    if (n === 1) return `Like this changes only this ${f.name}${on}.`;
    return `Like this changes the ${n !== undefined ? `${n} ` : ""}${plural(2, f.name)} like this one${on} only.`;
  }
  const all =
    f.uses !== undefined
      ? `all ${f.uses} ${plural(f.uses, f.name)}`
      : `every ${f.name}`;
  const where = f.screens > 1 ? ` on ${f.screens} screens` : on;
  return `Everywhere changes ${all}${where}.`;
}
