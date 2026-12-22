/**
 * The Design tab with nothing selected (#146; master doc › Canvas screens › C03, right pane "Design"): what the
 * project is (the **Project** rows) and how healthy it is (the **Design check** card). Pure: the facts come from what
 * the editor already loads (`/api/config`, `/api/tailwind`, `/api/tokens`, `/api/components`, `/api/settings`) and
 * the screen's live design check (`designCheckBus.ts`). A fact that isn't known leaves its row out; nothing is guessed.
 */
import type { AgentSettingsInfo } from "./api/settings.js";
import type { TailwindInfo } from "./api/tailwind.js";
import type { Token } from "./tokens.js";

export type CheckKind = "color" | "spacing" | "font-size" | "radius";
export interface CheckItem {
  kind: CheckKind;
}

/** What the editor knows about the project. Undefined: not known (yet), so its row is left out. */
export interface ProjectFacts {
  /** `Vite + React`, as the server names it. */
  framework?: string | undefined;
  /** `Tailwind v4`, `CSS Modules`, `Plain CSS`. */
  styling?: string | undefined;
  tokens?: readonly Token[] | undefined;
  /** The component catalog's size. */
  components?: number | undefined;
  /** The agent's provider label: `Claude Code`. */
  agent?: string | undefined;
}

export interface ProjectRow {
  label: "Framework" | "Styling" | "Tokens" | "Components" | "Agent";
  value: string;
}

/** `42 · light and dark` when a token has a dark value, else just the count. */
export function tokensValue(tokens: readonly Token[]): string {
  const dark = tokens.some((t) => t.themes && typeof t.themes.dark === "string");
  return dark ? `${tokens.length} · light and dark` : String(tokens.length);
}

/** Styling as the Tailwind probe tells it: only Tailwind is known for sure (null means "not Tailwind, or can't tell"). */
export function tailwindStyling(t: TailwindInfo | null | undefined): string | undefined {
  return t ? `Tailwind v${t.version}` : undefined;
}

/** The provider each run uses, by its catalog label without the aside: "Claude Code (your login)" → "Claude Code". */
export function agentLabel(info: Pick<AgentSettingsInfo, "resolved" | "providers"> | null | undefined): string | undefined {
  const id = info?.resolved?.provider;
  if (!id) return undefined;
  const label = info.providers
    ?.find((p) => p.id === id)
    ?.label?.replace(/\s*\([^)]*\)\s*$/, "")
    .trim();
  return label || undefined;
}

/** The rows in the master doc's order; a fact that isn't known has no row. */
export function projectRows(f: ProjectFacts): ProjectRow[] {
  const rows: ProjectRow[] = [];
  const text = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);
  const framework = text(f.framework);
  if (framework) rows.push({ label: "Framework", value: framework });
  const styling = text(f.styling);
  if (styling) rows.push({ label: "Styling", value: styling });
  if (f.tokens) rows.push({ label: "Tokens", value: tokensValue(f.tokens) });
  if (typeof f.components === "number" && Number.isFinite(f.components)) rows.push({ label: "Components", value: String(f.components) });
  const agent = text(f.agent);
  if (agent) rows.push({ label: "Agent", value: agent });
  return rows;
}

/** The live check's open findings, counted (the same count as the frame header's chip). */
export interface CheckFindings {
  count: number;
  byKind: Partial<Record<CheckKind, number>>;
}

export function checkFindings(open: readonly Pick<CheckItem, "kind">[]): CheckFindings {
  const byKind: Partial<Record<CheckKind, number>> = {};
  for (const i of open) byKind[i.kind] = (byKind[i.kind] ?? 0) + 1;
  return { count: open.length, byKind };
}

/**
 * The canvas's findings: every checked screen's, added up by kind (#146, the canvas's Design tab with nothing
 * selected). Null when no screen has been checked yet, so there is no card rather than a wrong "all clear".
 */
export function sumFindings(each: Iterable<CheckFindings | null | undefined>): CheckFindings | null {
  let out: CheckFindings | null = null;
  for (const f of each) {
    if (!f) continue;
    out ??= { count: 0, byKind: {} };
    out.count += f.count;
    for (const [kind, n] of Object.entries(f.byKind) as Array<[CheckKind, number]>) out.byKind[kind] = (out.byKind[kind] ?? 0) + n;
  }
  return out;
}

/** The all-clear for the canvas: as the System tab's health says it. */
export function canvasAllClear(screens: number): string {
  return `Every value on the ${screens} checked ${screens === 1 ? "screen" : "screens"} uses your tokens.`;
}

const KIND_WORDS: ReadonlyArray<[CheckKind, string, string]> = [
  ["color", "colour", "colours"],
  ["spacing", "spacing value", "spacing values"],
  ["font-size", "font size", "font sizes"],
  ["radius", "corner radius", "corner radii"],
];

/**
 * "3 colours and 1 spacing value bypass your tokens." With none: says everything is on your tokens (`allClear`, for
 * the canvas's several screens; by default the one screen's).
 */
export function checkSentence(f: CheckFindings, allClear = "Every value on this screen uses your tokens."): string {
  if (!f.count) return allClear;
  const parts = KIND_WORDS.flatMap(([kind, one, many]) => {
    const n = f.byKind[kind] ?? 0;
    return n ? [`${n} ${n === 1 ? one : many}`] : [];
  });
  // Kinds the words don't cover yet still count.
  const named = KIND_WORDS.reduce((n, [kind]) => n + (f.byKind[kind] ?? 0), 0);
  if (f.count > named) parts.push(`${f.count - named} other ${f.count - named === 1 ? "value" : "values"}`);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0]!;
  return `${list} ${f.count === 1 ? "bypasses" : "bypass"} your tokens.`;
}
