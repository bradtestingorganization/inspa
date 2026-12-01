/**
 * Variant planning (#188): before "give me 3 options" creates any worktree, one
 * agent call returns N named, specific directions for the selected element, each
 * with a concrete change list in design terms and tokens. Each variant's agent
 * run then gets its own direction and is told to change only that, and only in
 * the selected component's files. After the run, files changed outside those
 * are flagged on the board.
 *
 * Everything here is pure (no fs, no git) apart from `planVariants`, which only
 * calls the agent.
 */
import type { VariantDirection, VariantPlan } from "@inspa/protocol";
import { describeElementContext, scopeFiles, variantLetter } from "@inspa/agents";
import type { AgentAdapter, AgentEvent, EditContext, PlanRequest } from "./agent/types.js";

/** Moved to `@inspa/protocol` (#200): the agent adapters read them without importing core. */
export type { VariantDirection, VariantPlan };

/** Moved to `@inspa/agents` (#200) with the edit prompt, which builds on them. */
export { describeDirection, describeElementContext, scopeFiles } from "@inspa/agents";

/** Moved to `@inspa/agents` (#200) with the adapter interface, which names it. */
export type { PlanRequest };

/** Longest direction name / change line kept; longer text is cut. */
export const MAX_DIRECTION_NAME = 60;
export const MAX_CHANGE_LENGTH = 200;
/** At most this many change lines per direction. */
export const MAX_CHANGES = 8;

/** Thrown by `parsePlan` when the agent's answer isn't a usable plan. */
export class PlanParseError extends Error {
  override name = "PlanParseError";
}

function clean(s: unknown, max: number): string {
  return typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max).trim() : "";
}

/**
 * Validate and tidy a list of directions (from the agent, or edited by the
 * designer): names trimmed and unique, change lines trimmed, empty ones dropped.
 * Throws `PlanParseError` when it isn't a list of `{ name, changes }`.
 */
export function normalizeDirections(input: unknown, max = 26): VariantDirection[] {
  if (!Array.isArray(input)) throw new PlanParseError("directions must be a list");
  const out: VariantDirection[] = [];
  const seen = new Set<string>();
  for (const [i, raw] of input.entries()) {
    if (!raw || typeof raw !== "object") throw new PlanParseError(`direction ${i + 1} is not an object`);
    const r = raw as Record<string, unknown>;
    let name = clean(r["name"] ?? r["title"], MAX_DIRECTION_NAME);
    if (!name) throw new PlanParseError(`direction ${i + 1} has no name`);
    const rawChanges = r["changes"] ?? r["change"] ?? [];
    const list = typeof rawChanges === "string" ? [rawChanges] : rawChanges;
    if (!Array.isArray(list)) throw new PlanParseError(`direction "${name}" has no change list`);
    const changes = list
      .map((c) => clean(c, MAX_CHANGE_LENGTH))
      .filter(Boolean)
      .slice(0, MAX_CHANGES);
    for (let k = 2; seen.has(name.toLowerCase()); k++) name = `${clean(r["name"] ?? r["title"], MAX_DIRECTION_NAME - 3)} ${k}`;
    seen.add(name.toLowerCase());
    out.push({ name, changes });
  }
  if (out.length > max) throw new PlanParseError(`at most ${max} directions, got ${out.length}`);
  return out;
}

/** The first balanced JSON object or array in `text` (skips prose and ``` fences around it). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(text);
  const candidates = fenced ? [fenced[1]!, text] : [text];
  for (const src of candidates) {
    for (let start = 0; start < src.length; start++) {
      const open = src[start];
      if (open !== "{" && open !== "[") continue;
      const end = matchingClose(src, start);
      if (end < 0) continue;
      try {
        return JSON.parse(src.slice(start, end + 1));
      } catch {
        // keep looking
      }
    }
  }
  throw new PlanParseError("the agent's answer has no JSON plan");
}

function matchingClose(src: string, start: number): number {
  const stack: string[] = [];
  let inString = false;
  for (let i = start; i < src.length; i++) {
    const c = src[i]!;
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{" || c === "[") stack.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/**
 * Parse the planner's answer: JSON `{ "directions": [{ "name", "changes": [] }] }`
 * (or a bare array), possibly wrapped in prose or a ``` fence. Returns exactly `n`
 * directions (extra ones are dropped). Throws `PlanParseError` when it can't.
 */
export function parsePlan(raw: string, n: number): VariantDirection[] {
  const json = extractJson(raw);
  const list = Array.isArray(json) ? json : (json as Record<string, unknown>)?.["directions"];
  const directions = normalizeDirections(list, Number.MAX_SAFE_INTEGER);
  if (directions.length < n) {
    throw new PlanParseError(`the agent planned ${directions.length} direction(s), ${n} were asked for`);
  }
  const usable = directions.slice(0, n);
  const empty = usable.find((d) => d.changes.length === 0);
  if (empty) throw new PlanParseError(`direction "${empty.name}" has no concrete changes`);
  return usable;
}

/** The old behaviour, used when planning fails: N unnamed "distinct takes". */
export function fallbackPlan(n: number, reason: string): VariantPlan {
  return {
    directions: Array.from({ length: n }, (_, i) => ({ name: `Option ${variantLetter(i).toUpperCase()}`, changes: [] })),
    planned: false,
    note: `Couldn't plan distinct directions (${reason}), so each option was asked for a distinct take instead.`,
  };
}

/** The prompt the planner receives. Asks for JSON only. */
export function buildPlanPrompt(req: PlanRequest): string {
  return [
    "You are planning design options for a designer using Inspa, on a React app.",
    `Plan exactly ${req.n} clearly different, specific directions for the SELECTED ELEMENT only. Do not edit any files.`,
    "Each direction gets a short name (1–3 words) and a concrete change list in design terms, using the project's",
    "design tokens wherever one fits, with before→after values where you know them.",
    'Example change line: "row height 48→36px (var(--space-2) padding)" or "header 14px semibold, zebra rows with --color-surface-2".',
    "Keep every change on the selected element or its own component and CSS.",
    "",
    `Designer's request: ${req.prompt}`,
    "",
    ...describeElementContext(req.context),
    "",
    "Reply with JSON only, no prose, in this shape:",
    '{"directions":[{"name":"Compact","changes":["…","…"]}]}',
  ].join("\n");
}

// A copy of `scopeFiles`' private helper, which moved to @inspa/agents (#200); `outsideScope` normalises with it too.
function norm(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** `src/billing/InvoiceTable` from `src/billing/InvoiceTable.module.css`. */
function stemOf(p: string): string {
  const slash = p.lastIndexOf("/");
  const base = p.slice(slash + 1);
  const dot = base.indexOf(".");
  return p.slice(0, slash + 1) + (dot > 0 ? base.slice(0, dot) : base);
}

/**
 * Changed files that are outside the selected component: not one of `scopeFiles`,
 * not a sibling with the same name (`InvoiceTable.css` next to `InvoiceTable.tsx`),
 * and not named in the direction's change list.
 */
export function outsideScope(changed: string[], context: EditContext, direction?: VariantDirection): string[] {
  const files = scopeFiles(context);
  const stems = new Set([...files].map(stemOf));
  const mentioned = (direction?.changes ?? []).join("\n");
  return changed
    .map(norm)
    .filter((f) => {
      if (files.has(f) || stems.has(stemOf(f))) return false;
      const base = f.slice(f.lastIndexOf("/") + 1);
      return !(mentioned.includes(f) || (base && mentioned.includes(base)));
    })
    .sort();
}

export interface PlanVariantsOptions extends PlanRequest {
  agent: AgentAdapter;
  /** App root; the planner may read files there (it never writes). */
  cwd: string;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
}

/**
 * Ask the agent for N directions. Never throws for a bad plan: an agent without
 * `plan`, a failed call, or malformed output falls back to `fallbackPlan` with a
 * visible note. An aborted signal still throws.
 */
export async function planVariants(opts: PlanVariantsOptions): Promise<VariantPlan> {
  const { agent, n } = opts;
  if (!agent.plan) return fallbackPlan(n, `the ${agent.name} agent can't plan directions`);
  let raw: string;
  try {
    raw = await agent.plan(
      { prompt: opts.prompt, context: opts.context, n },
      { cwd: opts.cwd, ...(opts.signal ? { signal: opts.signal } : {}), ...(opts.onEvent ? { onEvent: opts.onEvent } : {}) },
    );
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    return fallbackPlan(n, `planning failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return { directions: parsePlan(raw, n), planned: true };
  } catch (err) {
    return fallbackPlan(n, err instanceof Error ? err.message : String(err));
  }
}
