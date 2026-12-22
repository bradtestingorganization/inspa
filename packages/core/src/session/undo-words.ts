/**
 * Undo one hand edit on a line a later one also changed (`className="bg-ink rounded-full"`): the word by word merge
 * `revertSteps` falls back to when git, which works by lines, finds a clash.
 */
import { matchLines } from "./revert-element.js";

interface Hunk {
  start: number;
  end: number;
  to: string[];
}

const words = (s: string) => s.match(/\s+|[\w-]+|[^\w\s-]/g) ?? [];

function hunks(from: string[], to: string[]): Hunk[] {
  const map = matchLines(from, to);
  const out: Hunk[] = [];
  let at = 0;
  let add: string[] = [];
  const upTo = (end: number) => {
    if (end > at || add.length) out.push({ start: at, end, to: add });
    add = [];
  };
  for (let i = 0; i < to.length; i++) {
    if (map[i] === -1) add.push(to[i]!);
    else {
      upTo(map[i]!);
      at = map[i]! + 1;
    }
  }
  upTo(from.length);
  return out;
}

/** What an edit made to hold its first value: a class list, or a rule. Its declarations go, it stays for the later ones. */
const HOLDER = [/^(\s+className=")([^"]*)"$/, /^(\s*\.[^{}]+\{)([^{}]*?)\s*\}\s*$/];

const clash = (a: Hunk, b: Hunk) => (a.start < b.end && b.start < a.end) || (a.start === b.start && a.end === a.start && b.end === b.start);

/**
 * `current` with the change `before` → `after` taken out. `kept`: a later edit lives in the class list or rule that
 * change made, so that stays. Null when a later edit changed the same words.
 */
export function undoWords(before: string, after: string, current: string): { text: string; kept: boolean } | null {
  const base = words(after);
  let undo: Hunk[];
  let later: Hunk[];
  try {
    undo = hunks(base, words(before));
    later = hunks(base, words(current));
  } catch {
    return null; // too far apart to match
  }
  let kept = false;
  for (const u of undo) {
    if (!later.some((l) => clash(u, l))) continue;
    const m = u.to.length ? null : HOLDER.map((re) => re.exec(base.slice(u.start, u.end).join(""))).find(Boolean);
    if (!m) return null;
    u.start += words(m[1]!).length;
    u.end = u.start + words(m[2]!).length;
    kept = true;
    if (later.some((l) => clash(u, l))) return null;
  }
  let text = "";
  let at = 0;
  for (const h of [...undo, ...later].sort((a, b) => a.start - b.start || a.end - b.end)) {
    text += base.slice(at, h.start).join("") + h.to.join("");
    at = h.end;
  }
  text += base.slice(at).join("");
  return { text: kept ? text.replace(/(className=")\s+/g, "$1") : text, kept };
}

/** Whether `before` → `after` only gave an element a className: the other half of a step whose rule is kept. */
export function onlyAddsClass(before: string, after: string): boolean {
  const undo = hunks(words(after), words(before));
  return undo.length === 1 && !undo[0]!.to.length && HOLDER[0]!.test(words(after).slice(undo[0]!.start, undo[0]!.end).join(""));
}
