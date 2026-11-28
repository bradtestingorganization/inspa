/**
 * Prompt @ mentions (#424): typing `@` in the prompt opens a popup of the project's
 * tokens and Library components; picking one inserts `@token-name` / `@ComponentName`.
 * The server resolves those names into structured references in the agent's context
 * (`extractMentions` in core/src/context.ts). Pure: finding the `@query` at the caret,
 * ranking, and inserting the pick.
 */
import { tokenKind, type Token } from "./tokens.js";

/** One row of the popup. `name` is what goes after the `@`. */
export type MentionItem =
  | { kind: "token"; name: string; token: string; value: string; file: string; color: boolean }
  | { kind: "component"; name: string; file: string };

/** How many rows the popup shows. */
export const MENTION_MAX = 8;

/** Characters a mention name is made of (token names: `color-accent`, `space.2`; components: `Button`). */
const NAME_CHAR = /[A-Za-z0-9_.-]/;

/** A CSS custom property's mention name: `--color-accent` → `color-accent`. */
export function mentionName(tokenName: string): string {
  return tokenName.replace(/^--/, "");
}

/**
 * The `@query` being typed at `caret`, or null. The `@` must start the prompt or follow
 * whitespace or an opening bracket/quote (so `me@example.com` is not a mention).
 */
export function mentionQuery(value: string, caret: number): { start: number; query: string } | null {
  if (caret < 0 || caret > value.length) return null;
  let i = caret;
  while (i > 0 && NAME_CHAR.test(value[i - 1]!)) i--;
  if (i === 0 || value[i - 1] !== "@") return null;
  const at = i - 1;
  if (at > 0 && !/[\s([{"'`]/.test(value[at - 1]!)) return null;
  return { start: at, query: value.slice(i, caret) };
}

/** 0 exact, 1 prefix, 2 a word inside the name starts with it, 3 substring; null no match. */
function score(name: string, query: string): number | null {
  const n = name.toLowerCase();
  const q = query.toLowerCase();
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[\s._-]+/);
  if (words.some((w) => w.startsWith(q))) return 2;
  if (n.includes(q)) return 3;
  return null;
}

export interface MentionSources {
  tokens: readonly Token[];
  components: readonly { name: string; file: string }[];
  /** Recently used token names (`--color-accent`), newest first (#392). Listed first for an empty query. */
  recent?: readonly string[];
}

function tokenItem(t: Token): MentionItem {
  return { kind: "token", name: mentionName(t.name), token: t.name, value: t.value, file: t.file, color: tokenKind(t) === "color" };
}

/**
 * The popup's rows for `query`. Prefix matches beat word matches beat substrings; ties go to
 * the shorter name, then alphabetical. Tokens and components are ranked together. An empty
 * query lists recent tokens first, then the other tokens, then components.
 */
export function rankMentions(query: string, src: MentionSources, max = MENTION_MAX): MentionItem[] {
  const seenToken = new Set<string>();
  const tokens: MentionItem[] = [];
  for (const t of src.tokens) {
    if (seenToken.has(t.name)) continue;
    seenToken.add(t.name);
    tokens.push(tokenItem(t));
  }
  const seenComp = new Set<string>();
  const comps: MentionItem[] = [];
  for (const c of src.components) {
    if (seenComp.has(c.name)) continue;
    seenComp.add(c.name);
    comps.push({ kind: "component", name: c.name, file: c.file });
  }
  const q = query.trim().replace(/^--/, "");
  if (!q) {
    const recent = (src.recent ?? [])
      .map((name) => tokens.find((t) => t.kind === "token" && t.token === name))
      .filter((t): t is MentionItem => !!t);
    const rest = tokens.filter((t) => !recent.includes(t));
    return [...recent, ...rest, ...comps].slice(0, max);
  }
  const scored: Array<{ item: MentionItem; s: number }> = [];
  for (const item of [...tokens, ...comps]) {
    const s = score(item.name, q);
    if (s !== null) scored.push({ item, s });
  }
  scored.sort((a, b) => a.s - b.s || a.item.name.length - b.item.name.length || a.item.name.localeCompare(b.item.name));
  return scored.slice(0, max).map((x) => x.item);
}

/** Replace the `@query` from `start` to `caret` with `@name ` (one trailing space). */
export function applyMention(value: string, start: number, caret: number, item: Pick<MentionItem, "name">): { value: string; caret: number } {
  const after = value.slice(caret);
  const text = `@${item.name}`;
  const pad = /^\s/.test(after) ? "" : " ";
  const next = value.slice(0, start) + text + pad + after;
  return { value: next, caret: start + text.length + pad.length };
}

/** Index after moving `delta` rows, wrapping around. */
export function moveActive(active: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (((active + delta) % count) + count) % count;
}
