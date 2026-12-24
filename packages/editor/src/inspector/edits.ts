/** Your edits: the changes made by hand, read from the session's steps, and which steps each undo takes back. */
import { stepsTaken } from "@inspa/protocol";
import { propWords, valueWords } from "../history/styleWords.js";
import { revertedSteps } from "../history/restore.js";
import { plainLine } from "../history/turns.js";
import type { Step } from "../session.js";

export interface HandEdit {
  /** The steps that made it, oldest first: the same property changed three times is one edit. */
  steps: number[];
  label: string;
  before: string | null;
  after: string | null;
}

export interface EditGroup {
  /** "Button on Invoices". */
  title: string;
  edits: HandEdit[];
}

const BY_HAND = new Set(["inspector", "text", "move", "tokens", "insert", "swap", "duplicate", "delete", "component"]);

/** Starts what the agent reads after the words of a hand edit it was asked to make: the edit counts as made by hand. */
export const BY_HAND_NOTE = "Edited by hand. ";
const byHand = (s: Step) => BY_HAND.has(s.kind ?? "") || (s.kind === "prompt" && !!s.prompt?.includes(`\n\n${BY_HAND_NOTE}`));

/** Why an edit is back as it was. */
export function unsaved(e?: unknown): string {
  if ((e as { reason?: string } | undefined)?.reason === "busy") return "Another change is still being saved. Try again in a moment.";
  if ((e as { reason?: string } | undefined)?.reason === "value") return "That isn't a value it can have. It's back as it was.";
  if (e instanceof TypeError) return "Inspa isn't answering, so that wasn't saved. It's back as it was.";
  return "Couldn't save that. It's back as it was.";
}

/** What a step made by hand is called, so its edit reads back as "Fill: brand to ink". */
export function editTitle(what: string, label: string, before: string | null, after: string | null): string {
  return [what, label, before === null && after === null ? null : `${before ?? "none"} → ${after ?? "none"}`].filter(Boolean).join(" · ");
}

function parse(s: Step): { what: string; label: string; before: string | null; after: string | null } {
  const text = (s.prompt ?? s.summary ?? s.label).split(`\n\n${BY_HAND_NOTE}`)[0]!;
  const own = /^(.+?) · (.+?)(?: · (.*) → (.*))?$/s.exec(text);
  if (own) return { what: own[1]!, label: own[2]!, before: own[3] ?? null, after: own[4] ?? null };
  const what = s.component ?? /([\w-]+)\.\w+:\d+/.exec(s.src ?? "")?.[1] ?? "Page";
  // A write with no name of its own: one declaration, as the daemon sums it up (".card width: 10px → 12px (Card.css)").
  const css = s.kind === "inspector" ? /^\S+ ([a-z-]+): (?:([^;]+?) → )?([^;]+?) \([^()]+\)$/.exec(text) : null;
  if (css) return { what, label: propWords(css[1]!), before: css[2] ? valueWords(css[2]) : null, after: valueWords(css[3]!) };
  return { what: s.kind === "tokens" ? "Library" : what, label: plainLine(text), before: null, after: null };
}

/** The hand edits that are in the files now, grouped by the thing and page they were made on. */
export function handEdits(steps: readonly Step[], cur: number, pageName: (route: string) => string | undefined): EditGroup[] {
  const gone = revertedSteps(steps, cur);
  const groups = new Map<string, EditGroup>();
  for (const s of steps) {
    if (s.n > cur || gone.has(s.n) || !byHand(s)) continue;
    const { what, ...edit } = parse(s);
    const page = s.route ? pageName(s.route) : undefined;
    const title = page ? `${what} on ${page}` : what;
    const group = groups.get(title) ?? { title, edits: [] };
    groups.set(title, group);
    const same = edit.after === null ? undefined : group.edits.find((e) => e.label === edit.label && e.after !== null);
    if (same) {
      same.steps.push(s.n);
      same.after = edit.after;
    } else group.edits.push({ steps: [s.n], ...edit });
  }
  return [...groups.values()];
}

/**
 * What Undo all takes back: every hand edit, and the undos made on the way. An undone edit can leave an empty rule or a
 * class that a later one still used; taking back the pair of them leaves the file as it was found.
 */
export function undoAllSteps(steps: readonly Step[], cur: number, live: readonly number[]): number[] {
  const all = new Set(live);
  const hand = new Set(steps.filter(byHand).map((s) => s.n));
  const taken = new Set(stepsTaken(steps, cur));
  for (const s of steps) {
    if (!taken.has(s.n) || !s.reverts?.length || !s.reverts.every((n) => hand.has(n))) continue;
    all.add(s.n);
    for (const n of s.reverts) all.add(n);
    hand.add(s.n);
  }
  return [...all].sort((a, b) => a - b);
}
