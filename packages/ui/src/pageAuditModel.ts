/**
 * Page audit (#351): turns the overlay's `inspa:audit` facts (every stamped
 * element's computed colours, spacing, font size, radii and text contrast pair)
 * into findings the designer can click: off-token values with the nearest token
 * and how far off they are, and text below WCAG AA. One finding per JSX element
 * (source location) and kind, with how many instances are on screen.
 *
 * Token matching is the Inspector's (`inspectorModel.ts`), the contrast maths is
 * `@inspa/core/contrast` (as in `a11yModel.ts`). Pure: no React, no DOM.
 */
import { checkContrast, parseRgba, passingTokens, WCAG, type ContrastResult } from "@inspa/core/contrast";
import { parseColor } from "@inspa/core/guardrails";
import { matchToken, tokensFor, type FieldKind } from "./inspectorModel.js";
import type { AuditElement, AuditProperty, Selection } from "./protocol.js";
import type { Token } from "./tokens.js";

export type AuditKind = "color" | "spacing" | "font-size" | "radius" | "contrast";

export const AUDIT_KINDS: readonly AuditKind[] = ["color", "spacing", "font-size", "radius", "contrast"];

export const AUDIT_KIND_LABELS: Record<AuditKind, string> = {
  color: "Off-token colour",
  spacing: "Off-token spacing",
  "font-size": "Off-token font size",
  radius: "Off-token radius",
  contrast: "Text contrast below AA",
};

/** Which audit kind (and Inspector field kind) a property is checked as. */
const PROP_KIND: Record<AuditProperty, Exclude<AuditKind, "contrast">> = {
  color: "color",
  "background-color": "color",
  "padding-top": "spacing",
  "padding-right": "spacing",
  "padding-bottom": "spacing",
  "padding-left": "spacing",
  "margin-top": "spacing",
  "margin-right": "spacing",
  "margin-bottom": "spacing",
  "margin-left": "spacing",
  "row-gap": "spacing",
  "column-gap": "spacing",
  "font-size": "font-size",
  "border-top-left-radius": "radius",
  "border-top-right-radius": "radius",
  "border-bottom-right-radius": "radius",
  "border-bottom-left-radius": "radius",
};

/** Longhands that read better as one shorthand when they all have the same value. */
const FAMILIES: ReadonlyArray<{ name: string; props: readonly AuditProperty[] }> = [
  { name: "padding", props: ["padding-top", "padding-right", "padding-bottom", "padding-left"] },
  { name: "margin", props: ["margin-top", "margin-right", "margin-bottom", "margin-left"] },
  { name: "gap", props: ["row-gap", "column-gap"] },
  {
    name: "border-radius",
    props: ["border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius"],
  },
];

/** Never flagged: zero and keywords (`auto`, `inherit`, `transparent`, `currentColor`, …). */
const NEVER = /^(0|0px|-0px|auto|none|normal|inherit|initial|unset|revert|revert-layer|transparent|currentcolor)$/i;

export interface NearestToken {
  name: string;
  value: string;
  /** `2px` for lengths, `Δ12` (RGB distance) for colours. */
  distance: string;
}

export interface AuditValue {
  /** `padding-left`, or the shorthand (`padding`) when every side has this value. */
  prop: string;
  value: string;
  nearest?: NearestToken;
}

export interface AuditContrast extends Pick<ContrastResult, "ratio" | "foreground" | "background" | "large"> {
  /** The AA ratio this text needs (4.5, or 3 for large text). */
  required: number;
  /** A background image is behind the text: the ratio is approximate. */
  approximate?: boolean;
  /** A colour token that would make the text pass, nearest first. */
  suggestion?: string;
}

export interface AuditFinding {
  /** Stable key: `kind|src`. */
  id: string;
  kind: AuditKind;
  src: string;
  usage?: string;
  component: string;
  tag: string;
  /** `src/App.tsx:12` (the `file:line` of `src`). */
  where: string;
  /** Instances of this element on screen with this kind of finding. */
  count: number;
  /** The off-token values (empty for contrast). */
  values: AuditValue[];
  contrast?: AuditContrast;
}

export interface AuditGroup {
  kind: AuditKind;
  label: string;
  findings: AuditFinding[];
}

export interface AuditReport {
  groups: AuditGroup[];
  /** Distinct off-token values (element × property × value). */
  offSystem: number;
  /** Distinct components (or files, for unnamed elements) with an off-token value. */
  components: number;
  contrastFailures: number;
}

/** `src/App.tsx:12:5` → `src/App.tsx:12`. */
export function whereOf(src: string): string {
  const m = /^(.+):(\d+):(\d+)$/.exec(src);
  return m ? `${m[1]}:${m[2]}` : src;
}

const num = (v: string): number => {
  const m = /^\s*(-?\d*\.?\d+)(px)?\s*$/i.exec(v);
  return m ? Number(m[1]) : NaN;
};

const round = (n: number) => Math.round(n * 100) / 100;

/** The nearest token of a field kind's scale to an off-token value, with how far it is. */
export function nearestToken(kind: FieldKind, value: string, tokens: readonly Token[]): NearestToken | undefined {
  const list = tokensFor(kind, tokens);
  if (kind === "color") {
    const rgb = parseColor(value);
    if (!rgb) return undefined;
    let best: { t: Token; d: number } | undefined;
    for (const t of list) {
      const c = parseColor(t.value);
      if (!c) continue;
      const d = Math.sqrt((c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2);
      if (!best || d < best.d) best = { t, d };
    }
    return best ? { name: best.t.name, value: best.t.value, distance: `Δ${Math.round(best.d)}` } : undefined;
  }
  const n = num(value);
  if (Number.isNaN(n) || !list.length) return undefined;
  const best = list.reduce((a, b) => (Math.abs(num(b.value) - n) < Math.abs(num(a.value) - n) ? b : a));
  return { name: best.name, value: best.value, distance: `${round(Math.abs(num(best.value) - n))}px` };
}

/**
 * Is this computed value off the design system? False for zero, keywords,
 * fully transparent colours, values equal to a token (in the theme the tokens
 * are for), and kinds the project has no tokens for (nothing to check against).
 */
export function isOffToken(prop: AuditProperty, value: string, tokens: readonly Token[]): boolean {
  const v = value.trim();
  if (!v || NEVER.test(v)) return false;
  const kind = PROP_KIND[prop];
  if (kind === "color") {
    const c = parseRgba(v);
    if (c && c[3] === 0) return false;
  }
  if (!tokensFor(kind, tokens).length) return false;
  return !matchToken(kind, v, tokens);
}

/** The off-token values of one element, sides merged into the shorthand when they agree. */
export function offTokenValues(values: AuditElement["values"], tokens: readonly Token[]): Array<AuditValue & { kind: AuditKind }> {
  const off = new Map<AuditProperty, string>();
  for (const [prop, value] of Object.entries(values) as Array<[AuditProperty, string]>) {
    if (prop in PROP_KIND && typeof value === "string" && isOffToken(prop, value, tokens)) off.set(prop, value.trim());
  }
  const out: Array<AuditValue & { kind: AuditKind }> = [];
  const done = new Set<AuditProperty>();
  for (const fam of FAMILIES) {
    const vals = fam.props.map((p) => off.get(p));
    if (vals.every((v) => v !== undefined && v === vals[0])) {
      fam.props.forEach((p) => done.add(p));
      out.push(entry(fam.name, fam.props[0]!, vals[0]!, tokens));
    }
  }
  for (const [prop, value] of off) if (!done.has(prop)) out.push(entry(prop, prop, value, tokens));
  return out;
}

function entry(label: string, prop: AuditProperty, value: string, tokens: readonly Token[]): AuditValue & { kind: AuditKind } {
  const kind = PROP_KIND[prop];
  const nearest = nearestToken(kind, value, tokens);
  return { kind, prop: label, value, ...(nearest ? { nearest } : {}) };
}

/** The element's text contrast when it fails AA, else undefined. */
export function contrastFailure(c: NonNullable<AuditElement["contrast"]>, tokens: readonly Token[]): AuditContrast | undefined {
  const input = { color: c.color, backgrounds: c.backgrounds, fontSize: c.fontSize, fontWeight: c.fontWeight };
  const r = checkContrast(input);
  if (!r || r.aa) return undefined;
  const suggestion = passingTokens({ change: "color", input, tokens, limit: 1 })[0]?.token;
  return {
    ratio: r.ratio,
    foreground: r.foreground,
    background: r.background,
    large: r.large,
    required: r.large ? WCAG.aa.large : WCAG.aa.normal,
    ...(c.backgroundImage ? { approximate: true } : {}),
    ...(suggestion ? { suggestion } : {}),
  };
}

/** Classify and group the overlay's audit facts against the project's tokens (already themed, see #289). */
export function auditPage(elements: readonly AuditElement[], tokens: readonly Token[]): AuditReport {
  const byId = new Map<string, AuditFinding>();
  const add = (el: AuditElement, kind: AuditKind): AuditFinding => {
    const id = `${kind}|${el.src}`;
    let f = byId.get(id);
    if (!f) {
      f = {
        id,
        kind,
        src: el.src,
        ...(el.usage ? { usage: el.usage } : {}),
        component: el.component,
        tag: el.tag,
        where: whereOf(el.src),
        count: 0,
        values: [],
      };
      byId.set(id, f);
    }
    f.count += Math.max(1, el.count || 1);
    return f;
  };
  for (const el of elements) {
    if (!el || typeof el.src !== "string" || !el.src || !el.values || typeof el.values !== "object") continue;
    const off = offTokenValues(el.values, tokens);
    for (const kind of AUDIT_KINDS) {
      const mine = off.filter((v) => v.kind === kind);
      if (!mine.length) continue;
      const f = add(el, kind);
      for (const { kind: _k, ...v } of mine) {
        if (!f.values.some((x) => x.prop === v.prop && x.value === v.value)) f.values.push(v);
      }
    }
    if (el.contrast && typeof el.contrast.color === "string" && Array.isArray(el.contrast.backgrounds)) {
      const fail = contrastFailure(el.contrast, tokens);
      if (fail) {
        const f = add(el, "contrast");
        if (!f.contrast || fail.ratio < f.contrast.ratio) f.contrast = fail;
      }
    }
  }
  const all = [...byId.values()];
  const groups = AUDIT_KINDS.map((kind) => ({
    kind,
    label: AUDIT_KIND_LABELS[kind],
    findings: all.filter((f) => f.kind === kind).sort((a, b) => b.count - a.count || a.where.localeCompare(b.where)),
  })).filter((g) => g.findings.length > 0);
  const offFindings = all.filter((f) => f.kind !== "contrast");
  return {
    groups,
    offSystem: offFindings.reduce((n, f) => n + f.values.length, 0),
    components: new Set(offFindings.map((f) => f.component || f.where.replace(/:\d+$/, ""))).size,
    contrastFailures: all.filter((f) => f.kind === "contrast").length,
  };
}

/**
 * The report without the off-token findings marked as intentional in the source (#1376: inline
 * `inspa-ignore-*` comments, as the server lists them: element → kinds, `*` = every kind), and
 * how many values that left out. Contrast failures are never marked.
 */
export function withoutIntentional(r: AuditReport, intentional: Readonly<Record<string, readonly string[]>>): { report: AuditReport; marked: number } {
  // `"<kind>=<value>"` is one value the team rules' `allow` list covers (#1496); the server decides which.
  const is = (f: AuditFinding, value: string) => {
    const kinds = f.kind === "contrast" ? undefined : intentional[f.src];
    return !!kinds && (kinds.includes("*") || kinds.includes(f.kind) || kinds.includes(`${f.kind}=${value}`));
  };
  let marked = 0;
  const groups = r.groups
    .map((g) => ({
      ...g,
      findings: g.findings.flatMap((f) => {
        const values = f.values.filter((v) => !is(f, v.value));
        if (values.length === f.values.length) return [f];
        marked += f.values.length - values.length;
        return values.length ? [{ ...f, values }] : [];
      }),
    }))
    .filter((g) => g.findings.length > 0);
  if (!marked) return { report: r, marked: 0 };
  const off = groups.flatMap((g) => (g.kind === "contrast" ? [] : g.findings));
  return {
    report: { groups, offSystem: off.reduce((n, f) => n + f.values.length, 0), components: new Set(off.map((f) => f.component || f.where.replace(/:\d+$/, ""))).size, contrastFailures: r.contrastFailures },
    marked,
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "12 off-system values in 5 components, 2 contrast failures", or null when the page is clean. */
export function summaryText(r: AuditReport): string | null {
  if (!r.offSystem && !r.contrastFailures) return null;
  const parts: string[] = [];
  if (r.offSystem) parts.push(`${plural(r.offSystem, "off-system value")} in ${plural(r.components, "component")}`);
  if (r.contrastFailures) parts.push(plural(r.contrastFailures, "contrast failure"));
  return parts.join(", ");
}

/** Is this a usable `inspa:audit` element list (a message from another frame could be anything)? */
export function isAuditElements(x: unknown): x is AuditElement[] {
  return (
    Array.isArray(x) &&
    x.every(
      (e) =>
        !!e &&
        typeof e === "object" &&
        typeof (e as AuditElement).src === "string" &&
        !!(e as AuditElement).values &&
        typeof (e as AuditElement).values === "object",
    )
  );
}

// ---------------------------------------------------------------------------
// Fixes (#403): "Use <token>" per finding and "Snap all to nearest token" as one
// code edit, through the same edit job the Inspector's Apply uses.

/** Most elements one edit job takes (`MAX_SELECTED` in core: the primary + 19 `also`). */
export const MAX_FIX_ELEMENTS = 20;

/** When a nearest token is too far to snap to without a look (unticked by default, "far from any token"). */
export interface SnapOptions {
  /** Lengths: more than this many steps of the scale away from the nearest token. Default 1. */
  maxSteps?: number;
  /** Colours: CIE76 ΔE to the nearest token above this. Default 10. */
  maxDeltaE?: number;
}

export const DEFAULT_SNAP: Required<SnapOptions> = { maxSteps: 1, maxDeltaE: 10 };

/** One value a finding can be fixed with: set `prop` to `var(token)` at the finding's element. */
export interface AuditFix {
  /** Stable key: `<finding id>|<prop>`. */
  id: string;
  findingId: string;
  kind: AuditKind;
  src: string;
  usage?: string;
  component: string;
  tag: string;
  where: string;
  prop: string;
  /** The value on the page now (for contrast: the text colour). */
  from: string;
  /** Token name, `--space-3`. */
  token: string;
  /** What is written: `var(--space-3)`. */
  value: string;
  /** Further than `SnapOptions` allow: unticked by default. */
  far: boolean;
  /** Snap all may take it (contrast fixes are one at a time). */
  snappable: boolean;
  /** The element is the root of a shared component (`usage`): the fix edits the component, every usage. */
  shared: boolean;
}

/** sRGB (0–255) → CIELAB (D65). */
function lab([r, g, b]: readonly number[]): [number, number, number] {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r!), lin(g!), lin(b!)];
  const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** CIE76 colour difference between two CSS colours, or NaN when either doesn't parse. */
export function deltaE(a: string, b: string): number {
  const ca = parseColor(a);
  const cb = parseColor(b);
  if (!ca || !cb) return NaN;
  const [l1, a1, b1] = lab(ca);
  const [l2, a2, b2] = lab(cb);
  return Math.sqrt((l1 - l2) ** 2 + (a1 - a2) ** 2 + (b1 - b2) ** 2);
}

const FIELD: Record<Exclude<AuditKind, "contrast">, FieldKind> = {
  color: "color",
  spacing: "spacing",
  "font-size": "font-size",
  radius: "radius",
};

/**
 * Is `nearest` too far from `value` to snap to unseen? Colours: ΔE above `maxDeltaE`.
 * Lengths: further than `maxSteps` steps of the scale, a step being the gap between the
 * nearest token and its neighbour on the value's side (the inner one past either end).
 */
export function isFar(
  kind: Exclude<AuditKind, "contrast">,
  value: string,
  nearest: Pick<NearestToken, "value">,
  tokens: readonly Token[],
  opts: SnapOptions = {},
): boolean {
  const { maxSteps, maxDeltaE } = { ...DEFAULT_SNAP, ...opts };
  if (kind === "color") {
    const d = deltaE(value, nearest.value);
    return Number.isNaN(d) || d > maxDeltaE;
  }
  const v = num(value);
  const t = num(nearest.value);
  if (Number.isNaN(v) || Number.isNaN(t)) return true;
  const scale = [...new Set(tokensFor(FIELD[kind], tokens).map((x) => num(x.value)).filter((n) => !Number.isNaN(n)))].sort((a, b) => a - b);
  const i = scale.indexOf(t);
  const off = Math.abs(v - t);
  if (off === 0) return false;
  const up = scale[i + 1];
  const down = scale[i - 1];
  const neighbour = v > t ? (up ?? down) : (down ?? up);
  const step = neighbour === undefined ? t : Math.abs(neighbour - t);
  return !(step > 0) || off > step * maxSteps;
}

/** The fixes a finding offers: one per off-token value with a nearest token, or the contrast suggestion. */
export function fixesFor(f: AuditFinding, tokens: readonly Token[], opts: SnapOptions = {}): AuditFix[] {
  const base = {
    findingId: f.id,
    kind: f.kind,
    src: f.src,
    ...(f.usage ? { usage: f.usage } : {}),
    component: f.component,
    tag: f.tag,
    where: f.where,
    shared: !!f.usage,
  };
  if (f.kind === "contrast") {
    const s = f.contrast?.suggestion;
    if (!s) return [];
    return [{ ...base, id: `${f.id}|color`, prop: "color", from: f.contrast!.foreground, token: s, value: `var(${s})`, far: false, snappable: false }];
  }
  const kind = f.kind;
  return f.values
    .filter((v): v is AuditValue & { nearest: NearestToken } => !!v.nearest)
    .map((v) => ({
      ...base,
      id: `${f.id}|${v.prop}`,
      prop: v.prop,
      from: v.value,
      token: v.nearest.name,
      value: `var(${v.nearest.name})`,
      far: isFar(kind, v.value, v.nearest, tokens, opts),
      snappable: true,
    }));
}

/** Every fix on the page, in report order. */
export function reportFixes(r: AuditReport, tokens: readonly Token[], opts: SnapOptions = {}): AuditFix[] {
  return r.groups.flatMap((g) => g.findings.flatMap((f) => fixesFor(f, tokens, opts)));
}

/** Ticked by default: every snappable fix that isn't far. `overrides` are the designer's own ticks. */
export function isTicked(fix: AuditFix, overrides: Readonly<Record<string, boolean>> = {}): boolean {
  if (!fix.snappable) return false;
  return overrides[fix.id] ?? !fix.far;
}

/** One element's changes in a fix batch. */
export interface FixGroup {
  src: string;
  usage?: string;
  component: string;
  tag: string;
  shared: boolean;
  changes: Array<{ prop: string; value: string; token: string; from: string }>;
}

export interface FixBatch {
  groups: FixGroup[];
  /** Values in the batch. */
  count: number;
  /** Fixes left out because the batch already had `MAX_FIX_ELEMENTS` elements. */
  skipped: number;
}

/**
 * The fixes as one edit: grouped per element (`src`, where the value is written; for a shared
 * component's root that is the component), at most `MAX_FIX_ELEMENTS` elements, one change
 * per property (the first wins).
 */
export function fixBatch(fixes: readonly AuditFix[]): FixBatch {
  const groups: FixGroup[] = [];
  let count = 0;
  let skipped = 0;
  for (const x of fixes) {
    let g = groups.find((y) => y.src === x.src);
    if (!g) {
      if (groups.length >= MAX_FIX_ELEMENTS) {
        skipped++;
        continue;
      }
      g = { src: x.src, ...(x.usage ? { usage: x.usage } : {}), component: x.component, tag: x.tag, shared: x.shared, changes: [] };
      groups.push(g);
    }
    if (g.changes.some((c) => c.prop === x.prop)) continue;
    g.changes.push({ prop: x.prop, value: x.value, token: x.token, from: x.from });
    count++;
  }
  return { groups, count, skipped };
}

const elementLabel = (g: Pick<FixGroup, "component" | "tag">) => `<${g.component || g.tag}>`;

/**
 * The edit instruction: a first line History shows, then one block per element with the
 * Inspector's `- prop: var(--token) (token --token)` lines (the FakeAgent reads them).
 */
export function fixPrompt(b: FixBatch): string {
  const first = b.groups[0]?.changes[0];
  const lead =
    b.count === 1 && first
      ? `Use ${first.token} for ${first.prop} on ${elementLabel(b.groups[0]!)} (page audit)`
      : `Snap ${plural(b.count, "off-token value")} on ${plural(b.groups.length, "element")} to the nearest token (page audit)`;
  const blocks = b.groups.map((g) => {
    const head = g.shared
      ? `${elementLabel(g)} at ${whereOf(g.src)} (the <${g.component}> component itself, every usage):`
      : `${elementLabel(g)} at ${whereOf(g.src)}:`;
    return [head, ...g.changes.map((c) => `- ${c.prop}: ${c.value} (token ${c.token})`)].join("\n");
  });
  return [
    lead,
    "Apply these visual changes made on the Inspa design canvas. Change the source code so the element renders this way, " +
      "following how the file already styles things (its CSS file, className or style prop). Use the token given as var(--token). " +
      "Each value replaces an off-token value found by the page audit. Keep everything else the same.",
    ...blocks,
  ].join("\n\n");
}

/** The edit selection for a batch: the first element, the rest in `also`, each at its `src`. */
export function fixSelection(b: FixBatch): (Selection & { scope?: "component"; also?: Array<{ src: string; component?: string }> }) | null {
  const [g, ...rest] = b.groups;
  if (!g) return null;
  const source = /^(.+?):(\d+)(?::(\d+))?$/.exec(g.src);
  const sel: Selection & { scope?: "component" } = {
    src: g.src,
    source: source ? { file: source[1]!, line: Number(source[2]), column: source[3] ? Number(source[3]) : 1 } : null,
    component: g.component,
    ...(g.usage ? { usage: g.usage, scope: "component" as const } : {}),
    tag: g.tag,
    props: {},
    rect: { x: 0, y: 0, width: 0, height: 0 },
    label: `${elementLabel(g)} ${whereOf(g.src)}`,
    text: "",
  };
  return rest.length ? { ...sel, also: rest.map((x) => ({ src: x.src, ...(x.component ? { component: x.component } : {}) })) } : sel;
}
