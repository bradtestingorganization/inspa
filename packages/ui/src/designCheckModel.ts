/**
 * Design check on the live screen (#1376): the page audit's off-system values (`pageAuditModel.ts`,
 * the same findings and suggested tokens Page audit lists) as one flat list of items, split into
 * the ones that count and the ones marked as intentional in the source (inline `inspa-ignore-*`
 * comments, read by the server). One item is one value on one JSX element: one row in the check
 * popover and one tag on the page, so the chip's count, the list and the overlay always agree.
 *
 * Contrast failures are not part of it: they are not off-system values (Page audit lists them).
 * Pure: no React, no DOM.
 */
import { parseColor } from "@inspa/core/guardrails";
import { auditPage, fixBatch, fixesFor, type AuditFix, type AuditKind, type FixBatch, type SnapOptions } from "./pageAuditModel.js";
import { MAX_CHECK_MARKS, type AuditElement, type AuditProperty, type CheckMark } from "./protocol.js";
import type { Token } from "./tokens.js";

export type CheckKind = Exclude<AuditKind, "contrast">;

/** What the server answers for an element: the kinds marked as intentional there (`*` = every kind). */
export type IntentionalMap = Readonly<Record<string, readonly string[]>>;

export interface CheckItem {
  /** `<kind>|<src>|<prop>`: the same key as the value's `AuditFix`, the page mark and the row. */
  id: string;
  kind: CheckKind;
  src: string;
  component: string;
  tag: string;
  /** `src/App.tsx:12`. */
  where: string;
  /** Instances of the element on screen. */
  count: number;
  /** `padding` (all sides) or a longhand. */
  prop: string;
  /** The value on the page now: `13px`, `rgb(18, 52, 86)`. */
  value: string;
  /** Short text for the tag and the row: `13px → space-3`. */
  label: string;
  /** The nearest token to write, when there is one. */
  fix?: AuditFix;
  /** Marked as intentional in the source: listed apart, never counted. */
  intentional: boolean;
}

export interface DesignCheckView {
  /** The off-system values that count, in Page audit's order. */
  open: CheckItem[];
  /** The ones marked as intentional. */
  intentional: CheckItem[];
  /** What Fix all writes: every open item whose token is near enough to take unseen (Page audit's rule). */
  fixAll: FixBatch;
  /** Open items left out of Fix all because their nearest token is far. */
  far: number;
  /** Every element a finding is on, for the server's intentional lookup. */
  srcs: string[];
  /** Every value found (element, kind, value), for the server to judge against the team rules' `allow` list. */
  values: { src: string; kind: string; value: string }[];
}

/** The longhand the overlay verifies for a shorthand the audit merged equal sides into. */
const FIRST_LONGHAND: Record<string, AuditProperty> = {
  padding: "padding-top",
  margin: "margin-top",
  gap: "row-gap",
  "border-radius": "border-top-left-radius",
};

const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

/** `rgb(18, 52, 86)` → `#123456` (as designers write colours); anything else unchanged. */
export function shortValue(kind: CheckKind, value: string): string {
  if (kind !== "color") return value;
  const rgb = parseColor(value);
  return rgb ? `#${hex(rgb[0])}${hex(rgb[1])}${hex(rgb[2])}` : value;
}

/** `--space-3` → `space-3`. */
export const tokenLabel = (name: string) => name.replace(/^--/, "");

/** `13px → space-3`, or `padding: 13px` when no token is near. */
export function checkLabel(kind: CheckKind, prop: string, value: string, token?: string): string {
  const v = shortValue(kind, value);
  return token ? `${v} → ${tokenLabel(token)}` : `${prop}: ${v}`;
}

/**
 * Is `kind` at `src` marked as intentional? With `value`: also when the server listed that very
 * value (`"<kind>=<value>"`: the team rules' `allow` list in `inspa.config.json`, #1496).
 */
export function isIntentional(map: IntentionalMap, src: string, kind: string, value?: string): boolean {
  const kinds = map[src];
  return !!kinds && (kinds.includes("*") || kinds.includes(kind) || (value !== undefined && kinds.includes(`${kind}=${value}`)));
}

/** The check for one screen, from the overlay's audit facts, the project's tokens and the server's intentional marks. */
export function designCheck(elements: readonly AuditElement[], tokens: readonly Token[], intentional: IntentionalMap = {}, snap: SnapOptions = {}): DesignCheckView {
  const report = auditPage(elements, tokens);
  const open: CheckItem[] = [];
  const marked: CheckItem[] = [];
  const srcs = new Set<string>();
  const values = new Map<string, { src: string; kind: string; value: string }>();
  for (const group of report.groups) {
    if (group.kind === "contrast") continue;
    const kind = group.kind;
    for (const f of group.findings) {
      srcs.add(f.src);
      const fixes = fixesFor(f, tokens, snap);
      for (const v of f.values) {
        values.set(`${f.src}\n${kind}\n${v.value}`, { src: f.src, kind, value: v.value });
        const skip = isIntentional(intentional, f.src, kind, v.value);
        const id = `${f.id}|${v.prop}`;
        const fix = fixes.find((x) => x.id === id);
        (skip ? marked : open).push({
          id,
          kind,
          src: f.src,
          component: f.component,
          tag: f.tag,
          where: f.where,
          count: f.count,
          prop: v.prop,
          value: v.value,
          label: checkLabel(kind, v.prop, v.value, fix?.token),
          ...(fix ? { fix } : {}),
          intentional: skip,
        });
      }
    }
  }
  const near = open.flatMap((i) => (i.fix && !i.fix.far ? [i.fix] : []));
  return { open, intentional: marked, fixAll: fixBatch(near), far: open.filter((i) => i.fix?.far).length, srcs: [...srcs].sort(), values: [...values.keys()].sort().map((k) => values.get(k)!) };
}

/** The marks the overlay draws: one per open item (at most `MAX_CHECK_MARKS`). */
export function checkMarks(items: readonly CheckItem[]): CheckMark[] {
  return items.slice(0, MAX_CHECK_MARKS).map((i) => ({
    id: i.id,
    src: i.src,
    prop: FIRST_LONGHAND[i.prop] ?? (i.prop as AuditProperty),
    from: i.value,
    label: i.label,
    ...(i.fix ? { fix: { prop: i.fix.prop, value: i.fix.value } } : {}),
  }));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The chip: `3 off-system`, or `On system`. */
export function chipText(count: number): string {
  return count ? `${count} off-system` : "On system";
}

/** The popover's first line. */
export function checkSummary(view: Pick<DesignCheckView, "open" | "intentional">): string {
  const n = view.open.length;
  const m = view.intentional.length;
  if (!n) return m ? `Everything on this screen uses your tokens, apart from ${plural(m, "value")} marked as intentional.` : "Everything on this screen uses your tokens.";
  return `${plural(n, "off-system value")} on this screen. Point at one to preview its token on the page.`;
}
