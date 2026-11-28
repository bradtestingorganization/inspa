/**
 * Copy and paste style (#306): take one element's inspector fields (layout, type,
 * fill & border) and paste them onto another element, or every element of a
 * multi-selection, as pending inspector changes (#189) that Apply turns into one
 * code edit.
 *
 * Copy keeps the **token name** for every value that matches a design token, so a
 * paste writes `var(--token)`, never the raw computed value. A value that matches no
 * token is marked off-system (with the nearest token suggested) so the designer sees
 * it before Apply. Paste skips fields a target already has.
 *
 * Pure: no React, no DOM. The clipboard lives in the UI's memory for the session; no
 * system clipboard permission is needed.
 */
import { FIELDS, matchToken, offSystem, valueParts, type FieldDef, type FieldGroup, type OffSystem } from "./inspectorModel.js";
import type { StyleChange } from "./protocol.js";
import { tokenReference, type Token } from "./tokens.js";

/** One copied field. */
export interface ClipEntry {
  prop: string;
  label: string;
  group: FieldGroup;
  /** The computed value on the source element (`12px`, `rgb(43, 89, 255)`). */
  raw: string;
  /** What a paste writes: `var(--token)` when it matched, else the raw value. */
  value: string;
  /** The token the value matched, when it is one token. */
  token?: string;
  /** Not on the design system: no token matches. Null when on-system. */
  offSystem: OffSystem | null;
}

export interface StyleClip {
  /** `<PrimaryButton>`: the chip and History name the source by this. */
  source: string;
  /** `<PrimaryButton> src/App.tsx:12`, for the prompt. */
  sourceLabel: string;
  entries: ClipEntry[];
}

/** Values that never need a token. */
const KEYWORD = /^(auto|none|normal|inherit|initial|unset|revert|transparent|currentcolor|0|0px|fit-content|min-content|max-content|100%)$/i;

type Ctx = { fontSize?: string };

interface Resolved {
  value: string;
  token?: string;
  offSystem: OffSystem | null;
}

/** A computed `border` that draws nothing (`0px none rgb(…)`) is `none`. */
function noBorder(v: string): boolean {
  const parts = valueParts(v);
  return parts.some((p) => /^none$/i.test(p) || /^hidden$/i.test(p)) || /^0(px)?$/i.test(parts[0] ?? "");
}

/**
 * A computed value as the design system would write it: one token (`var(--space-3)`),
 * a shorthand of tokens and keywords (`var(--space-2) 0px`), a keyword, or the raw
 * value marked off-system.
 */
export function resolveValue(field: FieldDef, raw: string, tokens: readonly Token[], ctx: Ctx = {}): Resolved {
  const v = raw.trim();
  if (!v || field.kind === "enum" || field.kind === "toggle" || KEYWORD.test(v)) return { value: v, offSystem: null };
  if (field.kind === "border") {
    if (noBorder(v)) return { value: "none", offSystem: null };
    // `1px solid rgb(…)`: the colour is the part a token names.
    const parts = valueParts(v);
    const colorAt = parts.findIndex((p) => !!matchToken("color", p, tokens));
    if (colorAt !== -1) {
      const t = matchToken("color", parts[colorAt]!, tokens, { prop: field.prop })!;
      parts[colorAt] = tokenReference(t.name);
      return { value: parts.join(" "), offSystem: null };
    }
    return { value: v, offSystem: offSystem(field, v, tokens) ?? {} };
  }
  const whole = matchToken(field.kind, v, tokens, { ...ctx, prop: field.prop });
  if (whole) return { value: tokenReference(whole.name), token: whole.name, offSystem: null };
  const parts = valueParts(v);
  if (parts.length > 1 && field.kind !== "font-family" && field.kind !== "shadow") {
    const mapped = parts.map((p) => {
      if (KEYWORD.test(p)) return p;
      const t = matchToken(field.kind, p, tokens, { ...ctx, prop: field.prop });
      return t ? tokenReference(t.name) : null;
    });
    if (mapped.every((p): p is string => p !== null)) return { value: mapped.join(" "), offSystem: null };
  }
  return { value: v, offSystem: offSystem(field, v, tokens) ?? {} };
}

const isFlex = (computed: Record<string, string>) => /flex/.test(computed.display ?? "");

/** Copy the inspector's fields from one element's computed style. */
export function copyStyle(
  computed: Record<string, string>,
  tokens: readonly Token[],
  source: { component: string; label: string },
): StyleClip {
  const ctx: Ctx = computed["font-size"] ? { fontSize: computed["font-size"] } : {};
  const flex = isFlex(computed);
  const entries: ClipEntry[] = [];
  for (const f of FIELDS) {
    if (f.flexOnly && !flex) continue;
    const raw = (computed[f.prop] ?? "").trim();
    if (!raw) continue;
    // Hide (#404) is copied only from a hidden element: a visible one's `display` is layout, not style.
    if (f.kind === "toggle" && raw !== f.on) continue;
    const r = resolveValue(f, raw, tokens, ctx);
    entries.push({
      prop: f.prop,
      label: f.label,
      group: f.group,
      raw,
      value: r.value,
      ...(r.token ? { token: r.token } : {}),
      offSystem: r.offSystem,
    });
  }
  return { source: `<${source.component}>`, sourceLabel: source.label, entries };
}

/** One row of the paste checklist. */
export interface PasteItem {
  prop: string;
  label: string;
  value: string;
  token?: string;
  offSystem: OffSystem | null;
  /** Indexes of the targets this field changes (the others already match). */
  targets: number[];
  /** Ticked: it is a pending change. Off-system values start unticked, so they are never written unseen. */
  checked: boolean;
}

/** Does a target's computed value already equal the copied one? */
function same(field: FieldDef, entry: ClipEntry, raw: string | undefined, tokens: readonly Token[], ctx: Ctx): boolean {
  if (raw === undefined) return false;
  const v = raw.trim();
  if (v === entry.raw) return true;
  return resolveValue(field, v, tokens, ctx).value === entry.value;
}

/**
 * The checklist a paste makes on `targets` (one computed style per selected element;
 * undefined while one hasn't arrived, which counts as different). A field every target
 * already has is skipped; a flex-only field skips targets that aren't flex containers.
 */
export function pastePlan(
  clip: StyleClip,
  targets: ReadonlyArray<Record<string, string> | null | undefined>,
  tokens: readonly Token[],
): PasteItem[] {
  const items: PasteItem[] = [];
  for (const e of clip.entries) {
    const field = FIELDS.find((f) => f.prop === e.prop);
    if (!field) continue;
    const idx: number[] = [];
    targets.forEach((t, i) => {
      if (field.flexOnly && t && !isFlex(t)) return;
      const ctx: Ctx = t?.["font-size"] ? { fontSize: t["font-size"] } : {};
      if (!same(field, e, t?.[e.prop], tokens, ctx)) idx.push(i);
    });
    if (!idx.length) continue;
    items.push({
      prop: e.prop,
      label: e.label,
      value: e.value,
      ...(e.token ? { token: e.token } : {}),
      offSystem: e.offSystem,
      targets: idx,
      checked: !e.offSystem,
    });
  }
  return items;
}

/** The pending inspector change a ticked item makes. */
export function pasteChange(item: Pick<PasteItem, "prop" | "value" | "token" | "offSystem">): StyleChange {
  if (item.token) return { prop: item.prop, value: tokenReference(item.token), token: item.token };
  return item.offSystem ? { prop: item.prop, value: item.value, offSystem: true } : { prop: item.prop, value: item.value };
}

/** Swap an off-system item for its suggested token (and tick it). */
export function withSuggestion(item: PasteItem): PasteItem {
  const s = item.offSystem?.suggestion;
  if (!s) return item;
  return { ...item, value: tokenReference(s), token: s, offSystem: null, checked: true };
}

/** The first line of the edit's prompt, which History shows: names the source and target(s). */
export function pasteLead(source: string, targets: readonly string[]): string {
  const onto = targets.length === 1 ? targets[0]! : `${targets.length} elements (${targets.join(", ")})`;
  return `Paste style from ${source} onto ${onto}.`;
}
