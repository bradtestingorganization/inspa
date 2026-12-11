/**
 * The suggestions above the composer (master doc › V3-08 Composer, CM-6 and state C; E14 SY-6: in under 50 ms). "/"
 * lists commands (names that start with the word first; descriptions only when no name does), the first highlighted,
 * so "/st" is /states and Tab inserts it. A screen's name offers Go to, highlighted only once the arrows reach it, so ↵
 * still sends the words. There is no row that repeats the prompt (#1310: it duplicated the input). Up to 6 rows. In
 * go-to mode (⌘P) only places. Pure, so it is tested without a DOM.
 */
import type { Frame } from "../doc.js";
import type { ComposerCommand } from "./commands.js";

export const MAX_ROWS = 6;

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
  const raw = text.trim();
  if (goTo) {
    const q = raw.toLowerCase();
    return frames
      .filter((f) => !q || placeMatches(f, q))
      .slice(0, MAX_ROWS)
      .map((frame) => ({ kind: "place", frame }) as const);
  }
  if (!raw) return [];
  const slash = raw.startsWith("/");
  const q = (slash ? raw.slice(1) : raw).toLowerCase();
  const rows: Suggestion[] = [];
  if (slash) {
    const word = q.split(/\s+/)[0] ?? "";
    // "/st" narrows to /states: a name that starts with the word wins; descriptions ("contrast") only when none does.
    const named = commands.filter((c) => c.name.startsWith(word));
    const hits = named.length || !word ? named : commands.filter((c) => has(c.description, word));
    for (const command of hits) rows.push({ kind: "command", command });
  } else if (q.length >= 2) for (const f of frames) if (placeMatches(f, q)) rows.push({ kind: "place", frame: f });
  return rows.slice(0, MAX_ROWS);
}

/**
 * The highlighted row: the one the arrows picked; else, after "/", the command typed in full or the first; in go-to
 * mode the first place. A screen offered for plain words is not highlighted (-1), so ↵ sends the words.
 */
export function activeIndex(rows: readonly Suggestion[], active: number, goTo: boolean, text = ""): number {
  if (!rows.length) return -1;
  if (active >= 0 && active < rows.length) return active;
  if (goTo) return 0;
  const raw = text.trim();
  if (!raw.startsWith("/")) return -1;
  const word = raw.slice(1).split(/\s+/)[0];
  const exact = rows.findIndex((r) => r.kind === "command" && r.command.name === word);
  return exact >= 0 ? exact : 0;
}

/** No git words in the composer (Decisions 29 Nov, unless "I ship code" is on). */
export const GIT_WORDS = /\b(PR|MR|pull request|branch|commit|main|push|pull|merge|rebase|diff)\b/i;
