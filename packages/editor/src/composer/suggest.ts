/**
 * The suggestions above the composer (master doc › E10 Composer, CM-11; E14 SY-6: in under 50 ms): commands with
 * their keys, then places, then the prompt as the last row, already highlighted, so ↵ always sends. Up to 8 rows.
 * In go-to mode (⌘P) only places. Pure, so it is tested without a DOM.
 */
import type { Frame } from "../doc.js";
import type { ComposerCommand } from "./commands.js";

export const MAX_ROWS = 8;

export type Suggestion = { kind: "command"; command: ComposerCommand } | { kind: "place"; frame: Frame } | { kind: "prompt"; text: string };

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
  const word = q.split(/\s+/)[0] ?? "";
  const rows: Suggestion[] = [];
  for (const c of commands) {
    const hit = slash ? c.name.startsWith(word) || (word.length > 0 && has(c.description, word)) : word.length >= 2 && c.name.startsWith(word);
    if (hit) rows.push({ kind: "command", command: c });
  }
  if (q.length >= 2) for (const f of frames) if (placeMatches(f, q)) rows.push({ kind: "place", frame: f });
  const out = rows.slice(0, MAX_ROWS - 1);
  out.push({ kind: "prompt", text: raw });
  return out;
}

/** The highlighted row: the one the arrows picked, else the prompt (the last), or in go-to mode the first place. */
export function activeIndex(rows: readonly Suggestion[], active: number, goTo: boolean): number {
  if (!rows.length) return -1;
  if (active >= 0 && active < rows.length) return active;
  // A command typed in full ("/name") is the command, not a prompt to the agent.
  const last = rows[rows.length - 1];
  const word = last?.kind === "prompt" && last.text.startsWith("/") ? last.text.slice(1).split(/\s+/)[0] : undefined;
  const exact = word ? rows.findIndex((r) => r.kind === "command" && r.command.name === word) : -1;
  if (exact >= 0) return exact;
  return goTo ? 0 : rows.length - 1;
}

/** No git words in the composer (Decisions 29 Nov, unless "I ship code" is on). */
export const GIT_WORDS = /\b(PR|MR|pull request|branch|commit|main|push|pull|merge|rebase|diff)\b/i;
