/**
 * The design system's health and context (the Design system UX docs page): what the System tab and the Design system page
 * show first, and the one-click fixes they offer. Pure: no React, no DOM.
 *
 * Everything starts from one `GET /api/system/audit` (core `auditSystem`): each token's uses and files, the values
 * written by hand where a token could be, and each file's local imports.
 *
 * - **Usage**: tokens ordered most used first; unused ones set apart (`splitUnused`).
 * - **Health**: the issues worth a click, ranked by how many lines they fix (`healthIssues`):
 *   hand-written values that are (nearly) a token → **Snap** them, grouped by kind;
 *   two tokens that look the same (ΔE under `NEAR_DELTA_E`, or the same length) → **Merge** the less used into the other;
 *   a token nothing uses → **Remove**; one value written by hand `MAKE_TOKEN_MIN` times or more with no token near → **Make a token**.
 *   Contrast is left to Page audit, which knows which colours are really on top of which (every pair of colour tokens
 *   would list pairs no screen draws).
 * - **Context**: the files a screen is made of (its page file's imports, plus the app shell every screen shares), so
 *   the panel leads with the tokens and components **on this screen**, and a token's change lists the screens it
 *   reaches (`affectedRoutes`).
 */
import { parseColor } from "@inspa/core/guardrails";
import type { AppRoute } from "./api.js";
import type { CatalogComponent } from "./components.js";
import { deltaE, isFar, nearestToken } from "./pageAuditModel.js";
import { lengthToPx, resolveTokenValue } from "./tokenPreviewModel.js";
import { type Token, tokenKind } from "./tokens.js";

export type RawKind = "color" | "spacing" | "radius" | "font-size";

export interface RawValue {
  kind: RawKind;
  value: string;
  prop: string;
  file: string;
  line: number;
}

export interface SystemAudit {
  uses: Record<string, { n: number; files: string[] }>;
  raw: RawValue[];
  rawTruncated: boolean;
  imports: Record<string, string[]>;
  files: number;
}

/** A fix the server makes (`POST /api/system/fix`, core `parseSystemFix`). */
export type SystemFix =
  | { kind: "snap"; items: Array<{ file: string; line: number; value: string; token: string }> }
  | { kind: "merge"; from: string; into: string }
  | { kind: "remove"; name: string }
  | { kind: "make-token"; name: string; value: string; tokenKind?: string; items: Array<{ file: string; line: number; value: string }> };

/** The preview of a fix: every line it changes (`after: null` = deleted, `line: 0` = added). */
export interface SystemFixPlan {
  kind: SystemFix["kind"];
  changes: Array<{ file: string; line: number; before: string; after: string | null }>;
  files: string[];
  stale: number;
  summary: string;
}

const KINDS: readonly RawKind[] = ["color", "spacing", "radius", "font-size"];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The audit from untrusted JSON: anything malformed is dropped. */
export function parseSystemAudit(raw: unknown): SystemAudit {
  const o = isObj(raw) ? raw : {};
  const uses: SystemAudit["uses"] = {};
  if (isObj(o.uses)) {
    for (const [k, v] of Object.entries(o.uses)) {
      if (isObj(v) && typeof v.n === "number") uses[k] = { n: v.n, files: Array.isArray(v.files) ? v.files.filter((f): f is string => typeof f === "string") : [] };
    }
  }
  const rawList = (Array.isArray(o.raw) ? o.raw : []).filter(
    (r): r is RawValue => isObj(r) && KINDS.includes(r.kind as RawKind) && typeof r.value === "string" && typeof r.prop === "string" && typeof r.file === "string" && typeof r.line === "number",
  );
  const imports: SystemAudit["imports"] = {};
  if (isObj(o.imports)) for (const [k, v] of Object.entries(o.imports)) if (Array.isArray(v)) imports[k] = v.filter((f): f is string => typeof f === "string");
  return {
    uses,
    raw: rawList.map(({ kind, value, prop, file, line }) => ({ kind, value, prop, file, line })),
    rawTruncated: o.rawTruncated === true,
    imports,
    files: typeof o.files === "number" ? o.files : 0,
  };
}

export function parseFixPlan(raw: unknown): SystemFixPlan {
  const o = isObj(raw) ? raw : {};
  const changes = (Array.isArray(o.changes) ? o.changes : []).filter(
    (c): c is SystemFixPlan["changes"][number] => isObj(c) && typeof c.file === "string" && typeof c.line === "number" && typeof c.before === "string" && (typeof c.after === "string" || c.after === null),
  );
  return {
    kind: (typeof o.kind === "string" ? o.kind : "snap") as SystemFix["kind"],
    changes: changes.map(({ file, line, before, after }) => ({ file, line, before, after })),
    files: Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === "string") : [],
    stale: typeof o.stale === "number" ? o.stale : 0,
    summary: typeof o.summary === "string" ? o.summary : "",
  };
}

// ---- Usage ----

/** A token's uses in code, or null when the audit doesn't know (not read yet, or a name without `--`). */
export const usesOf = (audit: SystemAudit | null | undefined, name: string): number | null => audit?.uses[name]?.n ?? null;

/** Tokens most used first; ties and unknown counts keep their order (unknown after known). */
export function byUsage<T extends Pick<Token, "name">>(tokens: readonly T[], audit: SystemAudit | null | undefined): T[] {
  if (!audit) return [...tokens];
  return tokens
    .map((t, i) => ({ t, i, n: usesOf(audit, t.name) }))
    .sort((a, b) => (a.n === null ? (b.n === null ? a.i - b.i : 1) : b.n === null ? -1 : b.n - a.n || a.i - b.i))
    .map((x) => x.t);
}

/** Tokens nothing uses, apart; unknown counts are never "unused". */
export function splitUnused<T extends Pick<Token, "name">>(tokens: readonly T[], audit: SystemAudit | null | undefined): { used: T[]; unused: T[] } {
  const used: T[] = [];
  const unused: T[] = [];
  for (const t of tokens) (usesOf(audit, t.name) === 0 ? unused : used).push(t);
  return { used, unused };
}

/** 0 → 0, the most used → 1: a log scale, so one hot token doesn't flatten the rest (the usage heat bar). */
export function heat(n: number | null, max: number): number {
  if (n === null || n <= 0 || max <= 0) return 0;
  return Math.max(0.08, Math.log(1 + n) / Math.log(1 + max));
}

// ---- Health ----

/** Two colours closer than this (CIE76 ΔE) look the same: about one just-noticeable difference. */
export const NEAR_DELTA_E = 3;
/** A value written by hand this many times, with no token near, is worth a token. */
export const MAKE_TOKEN_MIN = 3;

const editable = (t: Pick<Token, "file">) => t.file !== "tailwind" && !t.file.endsWith(".json");

export interface NearDuplicate {
  /** The one that stays (the more used). */
  keep: Token;
  /** The one merged into it. */
  drop: Token;
  keepUses: number;
  dropUses: number;
  /** `ΔE 1.2` or `same 8px`. */
  distance: string;
}

/** Is `a` defined through `b` (`--a: var(--b)`, through any chain)? */
function aliasOf(a: Token, b: Token, all: readonly Token[]): boolean {
  let v = a.value;
  for (let i = 0; i < 8; i++) {
    const m = /^var\(\s*(--[\w-]+)/.exec(v.trim());
    if (!m) return false;
    if (m[1] === b.name) return true;
    const next = all.find((t) => t.name === m[1]);
    if (!next) return false;
    v = next.value;
  }
  return false;
}

const darkOf = (t: Token) => (t.themes ? (Object.entries(t.themes).find(([k]) => /dark/i.test(k))?.[1] ?? Object.values(t.themes)[0] ?? null) : null);

/**
 * Tokens that look the same: colours within `NEAR_DELTA_E`, or lengths of the same kind with the same px. Aliases are
 * meant to match (`--text: var(--ink)`) and are never listed; neither is a pair whose dark values differ (a merge would
 * lose one). The less used is merged into the more used.
 */
export function nearDuplicates(tokens: readonly Token[], audit: SystemAudit | null | undefined, maxDeltaE = NEAR_DELTA_E): NearDuplicate[] {
  const out: NearDuplicate[] = [];
  const list = tokens.filter(editable);
  const value = (t: Token) => resolveTokenValue(t.value, tokens) ?? t.value;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!;
      const b = list[j]!;
      const ka = tokenKind(a);
      if (ka !== tokenKind(b) || aliasOf(a, b, tokens) || aliasOf(b, a, tokens)) continue;
      let distance: string | null;
      if (ka === "color") {
        const d = deltaE(value(a), value(b));
        if (Number.isNaN(d) || d > maxDeltaE) continue;
        const da = darkOf(a);
        const db = darkOf(b);
        if (!!da !== !!db) continue;
        if (da && db && !(deltaE(resolveTokenValue(da, tokens) ?? da, resolveTokenValue(db, tokens) ?? db) <= maxDeltaE)) continue;
        distance = `ΔE ${d.toFixed(1)}`;
      } else if (ka === "spacing" || ka === "radius") {
        const pa = lengthToPx(value(a));
        const pb = lengthToPx(value(b));
        if (pa === null || pb === null || pa !== pb || JSON.stringify(a.themes ?? {}) !== JSON.stringify(b.themes ?? {})) continue;
        distance = `same ${pa}px`;
      } else continue;
      const ua = usesOf(audit, a.name) ?? 0;
      const ub = usesOf(audit, b.name) ?? 0;
      const keepA = ua > ub || (ua === ub && a.name.length <= b.name.length);
      out.push({ keep: keepA ? a : b, drop: keepA ? b : a, keepUses: keepA ? ua : ub, dropUses: keepA ? ub : ua, distance });
    }
  }
  return out;
}

/** Editable tokens no line of code uses. */
export const unusedTokens = (tokens: readonly Token[], audit: SystemAudit | null | undefined): Token[] => tokens.filter((t) => editable(t) && usesOf(audit, t.name) === 0);

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");

/** One spelling per value: colours as lowercase `#rrggbb` (alpha kept when not 1), lengths as written. */
export function normalizeRaw(kind: RawKind, value: string): string {
  if (kind !== "color") return value.trim().toLowerCase();
  const c = parseColor(value);
  if (!c) return value.trim().toLowerCase();
  const a = (c as unknown as readonly number[])[3];
  return `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}${a !== undefined && a < 1 ? hex2(a * 255) : ""}`;
}

export interface RawGroup {
  /** `<kind>|<normalized value>`. */
  id: string;
  kind: RawKind;
  /** Normalized (`#1f2937`, `13px`). */
  value: string;
  sites: RawValue[];
  nearest?: { name: string; value: string; distance: string };
  /** The nearest token is too far to take unseen (Page audit's rule). */
  far: boolean;
}

/** A length in px for the nearest-token search (`1rem` → `16px`); null for `em` and anything else. */
const asPx = (v: string): string | null => {
  if (/em$/.test(v) && !/rem$/.test(v)) return null;
  const n = lengthToPx(v);
  return n === null ? null : `${n}px`;
};

/** Hand-written values grouped by kind and value, most repeated first, each with its nearest token. */
export function rawGroups(audit: SystemAudit | null | undefined, tokens: readonly Token[]): RawGroup[] {
  if (!audit) return [];
  const by = new Map<string, RawGroup>();
  for (const r of audit.raw) {
    const value = normalizeRaw(r.kind, r.value);
    const id = `${r.kind}|${value}`;
    let g = by.get(id);
    if (!g) {
      const probe = r.kind === "color" ? value : asPx(value);
      const nearest = probe ? nearestToken(r.kind, probe, tokens) : undefined;
      g = { id, kind: r.kind, value, sites: [], ...(nearest ? { nearest } : {}), far: !nearest || !probe || isFar(r.kind, probe, nearest, tokens) };
      by.set(id, g);
    }
    g.sites.push(r);
  }
  return [...by.values()].sort((a, b) => b.sites.length - a.sites.length || a.id.localeCompare(b.id));
}

/** The snap fix for these groups: every site of every group whose nearest token is near. */
export function snapFix(groups: readonly RawGroup[]): SystemFix | null {
  const items = groups.filter((g) => g.nearest && !g.far).flatMap((g) => g.sites.map((s) => ({ file: s.file, line: s.line, value: s.value, token: g.nearest!.name })));
  return items.length ? { kind: "snap", items } : null;
}

const PREFIX: Record<RawKind, string> = { color: "--color-", spacing: "--space-", radius: "--radius-", "font-size": "--font-size-" };

/** A name for a new token holding `value`: `--space-20`, `--color-1f2937`; numbered when taken. */
export function suggestTokenName(kind: RawKind, value: string, tokens: readonly Pick<Token, "name">[]): string {
  const taken = new Set(tokens.map((t) => t.name));
  const stem = PREFIX[kind] + (kind === "color" ? value.replace(/^#/, "").replace(/[^a-z0-9]/gi, "").slice(0, 8) || "new" : value.replace(/px$/, "").replace(/\./g, "_").replace(/[^a-z0-9_]/gi, ""));
  if (!taken.has(stem)) return stem;
  for (let i = 2; ; i++) if (!taken.has(`${stem}-${i}`)) return `${stem}-${i}`;
}

export type IssueKind = "snap" | "merge" | "remove" | "make-token";

export interface HealthIssue {
  id: string;
  kind: IssueKind;
  /** One line: what is wrong, in the designer's words. */
  title: string;
  /** What the fix does. */
  action: string;
  /** Lines it fixes (how it is ranked). */
  weight: number;
  fix: SystemFix;
  /** Colours to show beside it (a swatch per value). */
  swatches?: string[];
}

const KIND_WORDS: Record<RawKind, [string, string]> = {
  color: ["colour", "colours"],
  spacing: ["spacing value", "spacing values"],
  radius: ["radius", "radii"],
  "font-size": ["font size", "font sizes"],
};
const times = (n: number) => `${n}×`;

/**
 * The issues worth a click, most lines fixed first: one Snap per kind (every near value of that kind at once), each
 * near-duplicate pair, each value worth a token, then each unused token.
 */
export function healthIssues(tokens: readonly Token[], audit: SystemAudit | null | undefined): HealthIssue[] {
  if (!audit) return [];
  const groups = rawGroups(audit, tokens);
  const out: HealthIssue[] = [];
  for (const kind of KINDS) {
    const near = groups.filter((g) => g.kind === kind && g.nearest && !g.far);
    const fix = snapFix(near);
    if (!fix || fix.kind !== "snap") continue;
    const n = fix.items.length;
    out.push({
      id: `snap|${kind}`,
      kind: "snap",
      title: `${n} hand-written ${(n === 1 ? KIND_WORDS[kind][0] : KIND_WORDS[kind][1])} ${near.every((g) => g.nearest!.value.toLowerCase() === g.value) ? (n === 1 ? "equals" : "equal") : "near"} a token`,
      action: `Snap ${n === 1 ? "it" : "all"} to the nearest token`,
      weight: n,
      fix,
      ...(kind === "color" ? { swatches: near.slice(0, 6).map((g) => g.value) } : {}),
    });
  }
  for (const d of nearDuplicates(tokens, audit)) {
    out.push({
      id: `merge|${d.drop.name}|${d.keep.name}`,
      kind: "merge",
      title: `${d.drop.name} and ${d.keep.name} look the same (${d.distance}), used ${times(d.dropUses)} and ${times(d.keepUses)}`,
      action: `Merge ${d.drop.name} into ${d.keep.name}`,
      weight: d.dropUses + 1,
      fix: { kind: "merge", from: d.drop.name, into: d.keep.name },
      ...(tokenKind(d.keep) === "color" ? { swatches: [resolveTokenValue(d.drop.value, tokens) ?? d.drop.value, resolveTokenValue(d.keep.value, tokens) ?? d.keep.value] } : {}),
    });
  }
  for (const g of groups) {
    if (g.sites.length < MAKE_TOKEN_MIN || (g.nearest && !g.far)) continue;
    const name = suggestTokenName(g.kind, g.value, tokens);
    out.push({
      id: `make|${g.id}`,
      kind: "make-token",
      title: `${g.value} is hand-written ${times(g.sites.length)}, with no token near`,
      action: `Make it ${name}`,
      weight: g.sites.length,
      fix: { kind: "make-token", name, value: g.value, tokenKind: g.kind, items: g.sites.map((s) => ({ file: s.file, line: s.line, value: s.value })) },
      ...(g.kind === "color" ? { swatches: [g.value] } : {}),
    });
  }
  for (const t of unusedTokens(tokens, audit)) {
    out.push({ id: `remove|${t.name}`, kind: "remove", title: `${t.name} is never used`, action: `Remove ${t.name}`, weight: 0.5, fix: { kind: "remove", name: t.name } });
  }
  return out.sort((a, b) => b.weight - a.weight);
}

/** `3 to fix`, `On system`. */
export const healthLabel = (issues: readonly HealthIssue[]): string => (issues.length ? `${issues.length} to fix` : "On system");

// ---- Context: the files a screen is made of ----

const base = (f: string) => (f.split("/").pop() ?? f).replace(/\.[^.]+$/, "").toLowerCase();
const PAGE_SUFFIX = /(page|route|screen|view|loader|container)$/;

/**
 * The files a route's page is: its own file when the router names it, else (a nav link) the files named like its
 * last segment (`/invoices` → `InvoicesPage.tsx`, `InvoicesLoader.tsx`). Empty when nothing matches.
 */
export function routePageFiles(route: Pick<AppRoute, "path" | "file" | "source">, files: readonly string[]): string[] {
  if (route.source !== "link" && route.file) return [route.file];
  const seg = route.path.split("/").filter(Boolean).pop()?.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!seg) return [];
  return files.filter((f) => /\.(tsx|jsx|vue|svelte|astro|html)$/.test(f) && base(f).replace(PAGE_SUFFIX, "").replace(/[^a-z0-9]/g, "") === seg);
}

/** Every file reachable from `from` by imports, not entering `stop`. */
function reach(from: readonly string[], imports: SystemAudit["imports"], stop: ReadonlySet<string> = new Set()): Set<string> {
  const seen = new Set<string>();
  const todo = from.filter((f) => !stop.has(f));
  while (todo.length) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    for (const d of imports[f] ?? []) if (!seen.has(d) && !stop.has(d)) todo.push(d);
  }
  return seen;
}

/** Every file the audit knows (importers and imported). */
const knownFiles = (a: SystemAudit) => [...new Set([...Object.keys(a.imports), ...Object.values(a.imports).flat(), ...Object.values(a.uses).flatMap((u) => u.files), ...a.raw.map((r) => r.file)])];

/**
 * The app shell: what every screen shows (layout, nav, global styles), the files reachable from the app's entries
 * (files nothing imports) without entering any page.
 */
export function shellFiles(audit: SystemAudit, pages: ReadonlySet<string>): Set<string> {
  const imported = new Set(Object.values(audit.imports).flat());
  const entries = Object.keys(audit.imports).filter((f) => !imported.has(f));
  return reach(entries, audit.imports, pages);
}

export interface ScreenContext {
  /** The files this screen is made of. */
  files: Set<string>;
  /** False when the screen's own page couldn't be told apart (it is then the whole app). */
  specific: boolean;
}

/** The files `route` is made of: its page's imports plus the shell. Null without an audit. */
export function screenContext(route: Pick<AppRoute, "path" | "file" | "source">, routes: readonly Pick<AppRoute, "path" | "file" | "source">[], audit: SystemAudit | null | undefined): ScreenContext | null {
  if (!audit) return null;
  const files = knownFiles(audit);
  const allPages = new Set(routes.flatMap((r) => routePageFiles(r, files)));
  const mine = routePageFiles(route, files);
  const shell = shellFiles(audit, allPages);
  if (!mine.length) return { files: shell, specific: false };
  const own = new Set<string>();
  for (const p of mine) for (const f of reach([p], audit.imports, new Set([...allPages].filter((x) => !mine.includes(x))))) own.add(f);
  return { files: new Set([...shell, ...own]), specific: true };
}

/** Tokens and the tokens they are made of (`--text: var(--ink)` brings `--ink`). */
function withAliases(names: ReadonlySet<string>, tokens: readonly Token[]): Set<string> {
  const out = new Set(names);
  const byName = new Map(tokens.map((t) => [t.name, t]));
  const todo = [...names];
  while (todo.length) {
    const t = byName.get(todo.pop()!);
    const add = (name: string) => {
      if (out.has(name)) return;
      out.add(name);
      todo.push(name);
    };
    for (const m of t?.value.matchAll(/var\(\s*(--[\w-]+)/g) ?? []) add(m[1]!);
    for (const v of Object.values(t?.themes ?? {})) for (const m of v.matchAll(/var\(\s*(--[\w-]+)/g)) add(m[1]!);
  }
  return out;
}

/** The tokens used in these files (aliases followed), most used first. The tokens files themselves don't count. */
export function tokensIn(files: ReadonlySet<string>, tokens: readonly Token[], audit: SystemAudit): Token[] {
  const tokenFiles = new Set(tokens.map((t) => t.file));
  const direct = new Set(tokens.filter((t) => audit.uses[t.name]?.files.some((f) => files.has(f) && !tokenFiles.has(f))).map((t) => t.name));
  const all = withAliases(direct, tokens);
  return byUsage(tokens.filter((t) => all.has(t.name)), audit);
}

/** The components defined in these files, most used first. */
export function componentsIn<C extends Pick<CatalogComponent, "file" | "uses">>(files: ReadonlySet<string>, components: readonly C[]): C[] {
  return components.filter((c) => files.has(c.file)).sort((a, b) => b.uses - a.uses);
}

/**
 * The routes a change to `name` reaches: those whose screen is made of a file that uses it, or uses a token made from
 * it. Every route when the shell uses it. Dynamic routes are left out (they can't be shown without a value).
 */
export function affectedRoutes<R extends Pick<AppRoute, "path" | "file" | "source" | "dynamic">>(name: string, tokens: readonly Token[], audit: SystemAudit | null | undefined, routes: readonly R[]): R[] {
  if (!audit) return [];
  const tokenFiles = new Set(tokens.map((t) => t.file));
  // Every token that resolves through `name`.
  const through = new Set([name]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of tokens) {
      if (through.has(t.name)) continue;
      if ([t.value, ...Object.values(t.themes ?? {})].some((v) => [...v.matchAll(/var\(\s*(--[\w-]+)/g)].some((m) => through.has(m[1]!)))) {
        through.add(t.name);
        grew = true;
      }
    }
  }
  const useFiles = new Set([...through].flatMap((n) => audit.uses[n]?.files ?? []).filter((f) => !tokenFiles.has(f)));
  return routesMadeOf(useFiles, audit, routes);
}

/** The routes whose screen is made of any of these files (a component's file: the screens that show it). Dynamic routes are left out. */
export function routesMadeOf<R extends Pick<AppRoute, "path" | "file" | "source" | "dynamic">>(files: ReadonlySet<string>, audit: SystemAudit, routes: readonly R[]): R[] {
  if (!files.size) return [];
  const shown = routes.filter((r) => !r.dynamic);
  return shown.filter((r) => {
    const ctx = screenContext(r, shown, audit);
    return !!ctx && [...ctx.files].some((f) => files.has(f));
  });
}
