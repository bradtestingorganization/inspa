/**
 * @mentions in a comment (master doc › E13 People, PP-6). Pure. An @ at the start of a word opens the list of the
 * people in the session (and the agent); a pick writes `@First` and the thread keeps who was named. `@agent` asks the
 * agent (an editor runs it, a reviewer's becomes a proposal).
 */
import type { Person } from "../session.js";

export interface MentionOption {
  /** What is written after the @. */
  word: string;
  /** What the row reads. */
  label: string;
  agent?: boolean;
  role?: string;
}

/** The @ being typed at the caret: where it starts, and what follows it so far. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([\w.-]*)$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[2]!.length - 1, query: m[2]! } : null;
}

const first = (name: string) => name.trim().split(/\s+/)[0] ?? name;

/** Everyone who can be named: the session's people and thread authors, then the agent. Best matches first. */
export function mentionOptions(people: readonly Person[], authors: readonly string[], query: string, you?: string): MentionOption[] {
  const seen = new Set<string>();
  const out: MentionOption[] = [];
  for (const p of people) {
    if (p.agent) continue;
    const word = first(p.name);
    if (seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    out.push({ word, label: p.name, ...(p.role ? { role: p.role } : {}) });
  }
  for (const a of authors) {
    const word = first(a);
    if (seen.has(word.toLowerCase()) || a === you) continue;
    seen.add(word.toLowerCase());
    out.push({ word, label: a });
  }
  out.push({ word: "agent", label: "agent", agent: true, role: "Ask the agent" });
  const q = query.toLowerCase();
  return out.filter((o) => o.word.toLowerCase().startsWith(q) || o.label.toLowerCase().includes(q)).slice(0, 6);
}

/** Text with the @word at `start` (up to the caret) replaced by the pick and a space; the new caret. */
export function applyMention(text: string, start: number, caret: number, word: string): { text: string; caret: number } {
  const next = `${text.slice(0, start)}@${word} ${text.slice(caret)}`;
  return { text: next, caret: start + word.length + 2 };
}

/** The people a text names: the first words of `names` that appear as @word. `@agent` is not a person. */
export function mentionsIn(text: string, names: readonly string[]): string[] {
  const words = new Set([...text.matchAll(/(?:^|\s)@([\w.-]+)/g)].map((m) => m[1]!.toLowerCase()));
  return names.filter((n) => words.has(first(n).toLowerCase()));
}

export const asksAgent = (text: string): boolean => /(^|\s)@agent\b/i.test(text);

/** "2h", "4 min", "now": how long ago, for a message's age. */
export function age(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (Number.isNaN(s) || s < 45) return "now";
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}
