/**
 * Recent tokens (#392): the design tokens applied in this session, most recent
 * first, so the Inspector can offer them as one-click chips.
 *
 * Each entry remembers the property the token was last applied to (a colour token
 * on `background-color` comes back as a background chip). The list is per session:
 * stored in localStorage under the session id (every access wrapped in try/catch,
 * with an in-memory fallback), so it survives a UI reload, and a new session (a new
 * id) starts empty.
 *
 * The model functions are pure; the storage helpers at the bottom are the only
 * side effects. `RecentTokens.tsx` renders it.
 */
import { FIELDS, tokensFor, type FieldDef } from "./inspectorModel.js";
import type { StyleChange } from "./protocol.js";
import { tokenKind, type Token } from "./tokens.js";

/** How many tokens the Recent row keeps. */
export const RECENT_MAX = 8;

export interface RecentToken {
  /** The token name, e.g. `--color-accent`. */
  token: string;
  /** The Inspector property it was last applied to, e.g. `background-color`. */
  prop: string;
}

/**
 * Add the tokens of applied changes to the front of the list. Changes are in the
 * order they were made, so the last one ends up first. A token already in the list
 * moves to the front with its newest property (dedupe by token name). Capped at
 * `RECENT_MAX`. Changes without a whole-property token (typed values, per-side
 * padding) are skipped.
 */
export function addRecent(list: readonly RecentToken[], changes: readonly Pick<StyleChange, "prop" | "token">[]): RecentToken[] {
  let next = [...list];
  for (const c of changes) {
    if (!c.token) continue;
    next = [{ token: c.token, prop: c.prop }, ...next.filter((r) => r.token !== c.token)];
  }
  return next.slice(0, RECENT_MAX);
}

/** What a chip shows and does on the current selection. */
export interface RecentChip extends RecentToken {
  /** The token's value (`#2b59ff`, `16px`), or undefined when it's no longer in the project. */
  value?: string;
  /** A colour token: render a swatch. */
  color: boolean;
  /** The field it applies to (label for the chip title). */
  label: string;
  /** Why the chip can't be used on this selection, or null when it can. */
  disabled: string | null;
}

export interface ChipContext {
  /** The project's tokens. */
  tokens: readonly Token[];
  /** The selection's flex-ness: flex-only fields are hidden otherwise. */
  isFlex: boolean;
  /** The token each property already uses on the selection (pending change or matched computed value). */
  current: (prop: string) => string | undefined;
}

/** Turn the stored list into chips for the current selection: enabled, or disabled with a reason. */
export function recentChips(list: readonly RecentToken[], ctx: ChipContext): RecentChip[] {
  return list.map((r) => {
    const t = ctx.tokens.find((x) => x.name === r.token);
    const field: FieldDef | undefined = FIELDS.find((f) => f.prop === r.prop);
    const label = field?.label ?? r.prop;
    const color = t ? tokenKind(t) === "color" : false;
    let disabled: string | null = null;
    if (!t) disabled = `${r.token} is no longer in your tokens`;
    else if (!field) disabled = `${r.token} was used on ${r.prop}, which the Inspector doesn't edit`;
    else if (field.flexOnly && !ctx.isFlex) disabled = `${label} only applies to flex containers`;
    else if (!tokensFor(field.kind, ctx.tokens).some((x) => x.name === r.token))
      disabled = `${r.token} doesn't fit ${label.toLowerCase()}`;
    else if (ctx.current(r.prop) === r.token) disabled = `${label} already uses ${r.token}`;
    return { ...r, ...(t ? { value: t.value } : {}), color, label, disabled };
  });
}

/** Parse a stored list; anything malformed is dropped. */
export function parseRecent(raw: string | null | undefined): RecentToken[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v
      .filter(
        (x): x is RecentToken =>
          !!x && typeof x === "object" && typeof (x as RecentToken).token === "string" && typeof (x as RecentToken).prop === "string",
      )
      .map((x) => ({ token: x.token, prop: x.prop }))
      .slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

// ---- storage (per session) ----

const PREFIX = "inspa:recent-tokens:";
/** Fired on `window` when a session's list changes, so mounted rows re-read it. */
export const RECENT_EVENT = "inspa:recent-tokens";
const memory = new Map<string, RecentToken[]>();

function keyFor(sessionId: string | null): string {
  return PREFIX + (sessionId ?? "local");
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The list stored under `key`, or null when there is none. Memory is only the fallback when localStorage is unusable. */
function read(key: string): RecentToken[] | null {
  try {
    const s = storage();
    if (s) {
      const raw = s.getItem(key);
      return raw === null ? null : parseRecent(raw);
    }
  } catch {
    // fall through to memory
  }
  return memory.get(key) ?? null;
}

/**
 * This session's recent tokens. A fresh session gets its id only once the first
 * edit creates it, so that edit's tokens are recorded under the `local` key: a
 * session with no list of its own yet adopts the `local` list (the next save
 * moves it under the session's key and drops `local`).
 */
export function loadRecent(sessionId: string | null): RecentToken[] {
  const own = read(keyFor(sessionId));
  if (own !== null) return own;
  if (sessionId !== null) return read(keyFor(null)) ?? [];
  return [];
}

function save(sessionId: string | null, list: RecentToken[]): void {
  const key = keyFor(sessionId);
  memory.clear();
  memory.set(key, list);
  try {
    const s = storage();
    if (s) {
      // Only the current session's list is kept: older sessions' lists are dropped.
      for (let i = s.length - 1; i >= 0; i--) {
        const k = s.key(i);
        if (k && k.startsWith(PREFIX) && k !== key) s.removeItem(k);
      }
      s.setItem(key, JSON.stringify(list));
    }
  } catch {
    // memory only
  }
  try {
    window.dispatchEvent(new CustomEvent(RECENT_EVENT, { detail: { sessionId } }));
  } catch {
    // no window (tests without a DOM)
  }
}

/** Record the tokens of changes that were just applied. */
export function recordRecent(sessionId: string | null, changes: readonly Pick<StyleChange, "prop" | "token">[]): void {
  if (!changes.some((c) => c.token)) return;
  save(sessionId, addRecent(loadRecent(sessionId), changes));
}

/** Clear this session's list. */
export function clearRecent(sessionId: string | null): void {
  save(sessionId, []);
}
