/**
 * The list above the message box: the commands and skills that match what is typed after a /, or, in go-to mode (⌘P),
 * the pages. A plain message opens nothing. Up to 8 rows. Pure, so it is tested without a DOM.
 */
import type { Frame } from "../doc.js";
import type { ComposerCommand } from "./commands.js";

export const MAX_ROWS = 8;

export type Suggestion = { kind: "command"; command: ComposerCommand } | { kind: "place"; frame: Frame };

export interface SuggestInput {
  text: string;
  goTo: boolean;
  commands: readonly ComposerCommand[];
  frames: readonly Frame[];
}

const has = (hay: string, q: string) => hay.toLowerCase().includes(q);
const placeMatches = (f: Frame, q: string) => has(f.name, q) || (!!f.route && has(f.route, q));

export function suggestions({ text, goTo, commands, frames }: SuggestInput): Suggestion[] {
  const raw = text.trim().toLowerCase();
  if (goTo)
    return frames
      .filter((f) => !raw || placeMatches(f, raw))
      .slice(0, MAX_ROWS)
      .map((frame) => ({ kind: "place", frame }) as const);
  if (!raw.startsWith("/")) return [];
  const q = raw.slice(1);
  // Enter takes the first row, so a name typed in full comes before one that starts with it, and what only mentions it is last.
  const rank = ({ name, description }: ComposerCommand) => {
    const n = name.toLowerCase();
    if (n === q || q.startsWith(`${n} `)) return 0;
    if (n.startsWith(q)) return 1;
    return !/\s/.test(q) && has(description, q) ? 2 : 3;
  };
  return commands
    .map((command) => ({ command, rank: rank(command) }))
    .filter((r) => r.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_ROWS)
    .map(({ command }) => ({ kind: "command", command }) as const);
}

/** The highlighted row: the one the arrows picked, else the first. */
export function activeIndex(rows: readonly Suggestion[], active: number): number {
  if (!rows.length) return -1;
  return active >= 0 && active < rows.length ? active : 0;
}

/** No git words in the composer (Decisions 29 Nov, unless "I ship code" is on). */
export const GIT_WORDS = /\b(PR|MR|pull request|branch|commit|main|push|pull|merge|rebase|diff)\b/i;
