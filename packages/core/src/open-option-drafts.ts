/**
 * Open ×3 option sets (#1309; master doc › Product plan › PM-Specs-OP › OP-3, PF-Explore › Decide). With nothing
 * selected, each ×3 option is an open run that may change several screens (#1308: `Variant.openPlan`). Each option is
 * kept as one explore draft **set** on `refs/inspa/explore/<session>` (FR-19): one explore draft per option
 * (`<name>-<letter>`) holding every file the option changed, with one take per changed screen keyed by route, plus its
 * plan (screens, files) and the check pass's metrics. The set's record is `_options/<name>.json` on the same ref.
 *
 * Nothing here writes the working tree, the real index or the session branch, so `git status` stays clean before the
 * pick. Landing the picked option as one step is engine's `continueWithVariant`; {@link pickOpenOption} then records the
 * pick: the picked option's explore draft goes (its code is now the step), the others stay, marked Rejected with the
 * pick's criteria and reasons, and the pick's intent record lists every take (DX-2 trail), as a selection ×3 does.
 * {@link keepAllOpenOptions} keeps every option as an explore draft set and picks none.
 */
import type { ExploreRejected, OptionMetrics } from "@inspa/protocol";
import { optionDraftFiles } from "./draft-options.js";
import { withCriteria, withPick, withPickedAt, withPickedStep, withTake, type IntentRecord } from "./draft-intent.js";
import { isDraftName } from "./design-workspace.js";
import {
  createExploreDraft,
  deleteExploreDraft,
  markExploreDraftRejected,
  readExploreOptionSet,
  readPickIntent,
  writeExploreOptionSet,
  writePickIntent,
} from "./explore-drafts.js";

/** `*` in an open plan's screens: the option changes a file every screen shows (a shared header, a footer). */
export const EVERY_SCREEN = "*";

/** One option of an open ×3, as engine has it after the run (`Variant`, #1308). */
export interface OpenOptionInput {
  letter: string;
  /** The commit the option's branch started from; its diff to `branch` is what the option changed. */
  baseCommit: string;
  branch: string;
  /** The option's own plan (#1308): screens (`*`: every one), files, and one item per file with its screen. */
  openPlan?: { screens: string[]; files: string[]; items: Array<{ file: string; screen?: string; why?: string }> };
  direction?: { name: string; changes?: string[] };
  summary?: string;
  headline?: string;
  metrics?: OptionMetrics;
}

/** One screen an option changed: its route and the take on it, the option's files that screen shows. */
export interface OptionScreen {
  /** The screen's route (`/invoices`), or `*` for files every screen shows. */
  route: string;
  /** The take: the option's changed files for this screen, repo-relative, as kept in the option's explore draft. */
  files: string[];
}

/** One option of a set, as the decide strip previews it across screens. */
export interface OptionSetEntry {
  /** `A`, `B`, `C`. */
  label: string;
  /** The explore draft holding its files (`overdue-b`); absent when it changed nothing to keep. */
  draft?: string;
  /** One take per changed screen, keyed by route. */
  screens: OptionScreen[];
  /** Every file it changed, repo-relative. */
  files: string[];
  /** Its plan as the agent made it: screens and files. */
  plan: { screens: string[]; files: string[] };
  /** What it tried, one line. */
  summary?: string;
  metrics?: OptionMetrics;
  /** After a pick: `picked` or `rejected`, with the reasons it lost. */
  verdict?: "picked" | "rejected" | "kept";
  reasons?: string[];
}

/** The set's record, `_options/<name>.json` on the explore ref. */
export interface OptionSet {
  name: string;
  prompt: string;
  createdAt: string;
  options: OptionSetEntry[];
  criteria?: string[];
  /** Set once decided: the picked label, or `kept` for Keep all. */
  decided?: { picked?: string; keptAll?: boolean; why?: string; at: string; step?: number };
}

export interface KeepOpenOptionsInput {
  session: string;
  /** The set's name (a draft name, `make-overdue-louder`): its record, and its options' drafts `<name>-<letter>`. */
  name: string;
  prompt: string;
  options: OpenOptionInput[];
  /** What the pick will be judged on (RN-13), when set before ×3. */
  criteria?: string[];
}

function label(letter: string): string {
  const up = String(letter ?? "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z]$/.test(up)) throw new Error(`Not an option letter: ${JSON.stringify(letter)}`);
  return up;
}

/**
 * The option's takes, one per changed screen keyed by route: each changed file goes to the screen its plan item names;
 * a file the plan gives no screen (or `*`) goes to `*`, every screen. A changed file the plan doesn't list goes to `*`.
 * Routes in the plan's order, `*` last.
 */
export function optionScreens(files: readonly string[], plan?: OpenOptionInput["openPlan"]): OptionScreen[] {
  const byRoute = new Map<string, string[]>();
  for (const file of files) {
    const routes = [...new Set((plan?.items ?? []).filter((i) => i.file === file).map((i) => (i.screen?.trim() ? i.screen.trim() : EVERY_SCREEN)))];
    for (const route of routes.length ? routes : [EVERY_SCREEN]) {
      const list = byRoute.get(route) ?? [];
      if (!list.includes(file)) list.push(file);
      byRoute.set(route, list);
    }
  }
  // Routes in the plan's order (the order the agent listed its screens).
  const order = (route: string) => {
    const i = (plan?.items ?? []).findIndex((it) => it.screen?.trim() === route);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const out = [...byRoute]
    .filter(([r]) => r !== EVERY_SCREEN)
    .sort(([a], [b]) => order(a) - order(b))
    .map(([route, f]) => ({ route, files: f.sort() }));
  const every = byRoute.get(EVERY_SCREEN);
  if (every) out.push({ route: EVERY_SCREEN, files: every.sort() });
  return out;
}

/**
 * Keep every option of an open ×3 as an explore draft set on the session's explore ref, before any pick: one explore
 * draft per option with every file it changed, read from its branch, and the set's record listing per option its
 * screens with their takes, files, plan and metrics. Nothing on disk changes. Every git read happens first.
 */
export async function keepOpenOptions(root: string, input: KeepOpenOptionsInput): Promise<OptionSet> {
  const { session, name, prompt } = input;
  if (!isDraftName(name)) throw new Error(`Not a draft name: ${JSON.stringify(name)}`);
  if (!prompt?.trim()) throw new Error("The prompt the options were made for is required");
  if (!input.options?.length) throw new Error("No options to keep");
  const labels = input.options.map((o) => label(o.letter));
  if (new Set(labels).size !== labels.length) throw new Error(`Two options share a letter: ${labels.join(", ")}`);
  for (const c of input.criteria ?? []) if (/[\r\n]/.test(c)) throw new Error("A criterion must be one line");

  const reads = [];
  for (const o of input.options) reads.push({ o, files: await optionDraftFiles(root, o) });

  const entries: OptionSetEntry[] = [];
  for (const { o, files } of reads) {
    const rels = Object.keys(files).sort();
    const summary = (o.direction?.name || o.headline || o.summary || "").split("\n")[0]!.trim();
    let draft: string | undefined;
    if (rels.length) {
      const record = await createExploreDraft(root, session, {
        name: `${name}-${label(o.letter).toLowerCase()}`,
        parent: null,
        intent: { asked: prompt.trim() },
        fidelity: "real",
        files,
      });
      draft = record.id;
    }
    entries.push({
      label: label(o.letter),
      ...(draft ? { draft } : {}),
      screens: optionScreens(rels, o.openPlan),
      files: rels,
      plan: { screens: [...(o.openPlan?.screens ?? [])], files: [...(o.openPlan?.files ?? [])] },
      ...(summary ? { summary } : {}),
      ...(o.metrics ? { metrics: o.metrics } : {}),
    });
  }
  const set: OptionSet = {
    name,
    prompt: prompt.trim(),
    createdAt: new Date().toISOString(),
    options: entries,
    ...(input.criteria?.length ? { criteria: input.criteria.map((c) => c.trim()) } : {}),
  };
  await writeExploreOptionSet(root, session, name, `${JSON.stringify(set, null, 2)}\n`);
  return set;
}

/** Option set `name`, or undefined when the session has none. */
export async function readOptionSet(root: string, session: string, name: string): Promise<OptionSet | undefined> {
  const text = await readExploreOptionSet(root, session, name);
  if (!text) return undefined;
  try {
    const set = JSON.parse(text) as OptionSet;
    return set && Array.isArray(set.options) ? set : undefined;
  } catch {
    return undefined;
  }
}

export interface PickOpenOptionInput {
  /** The picked option's letter. */
  picked: string;
  why?: string;
  /** Criteria added at the pick replace the set's. */
  criteria?: string[];
  /** Why each other option lost, by letter (`{ A: "too loud" }`). */
  rejected?: Record<string, string>;
  /** The session step the pick made (`continueWithVariant`'s checkpoint). */
  step?: number;
  at?: string;
}

/**
 * Record the pick of an open option set, after engine landed the picked option as one step: the picked option's
 * explore draft is removed (its code is the step now); every other option stays an explore draft, marked Rejected with
 * the pick's criteria, its reasons and metrics; the pick's intent record (`_picks/<name>/intent.md`) lists every take
 * and why it lost. Throws when the set or the letter is unknown. Never touches the working tree.
 */
export async function pickOpenOption(root: string, session: string, name: string, input: PickOpenOptionInput): Promise<OptionSet> {
  const set = await readOptionSet(root, session, name);
  if (!set) throw new Error(`No option set ${JSON.stringify(name)}`);
  const won = label(input.picked);
  if (!set.options.some((o) => o.label === won)) throw new Error(`Option ${won} is not one of the set's options`);
  if (input.why !== undefined && /[\r\n]/.test(input.why)) throw new Error("Why the winner won must be one line");
  const criteria = input.criteria?.length ? input.criteria.map((c) => c.trim()) : set.criteria;
  const reasonOf = (l: string) =>
    Object.entries(input.rejected ?? {})
      .filter(([k]) => k.toUpperCase() === l)
      .map(([, v]) => String(v).replace(/\s+/g, " ").trim())
      .filter(Boolean);
  const at = input.at ?? new Date().toISOString();

  const options: OptionSetEntry[] = [];
  for (const o of set.options) {
    if (o.label === won) {
      if (o.draft) await deleteExploreDraft(root, session, o.draft);
      const { draft: _gone, ...rest } = o;
      options.push({ ...rest, verdict: "picked" });
      continue;
    }
    const reasons = reasonOf(o.label);
    if (o.draft) {
      const rejected: ExploreRejected = {
        pick: name,
        option: o.label,
        won,
        reasons,
        ...(criteria?.length ? { criteria } : {}),
        ...(o.metrics ? { metrics: o.metrics } : {}),
      };
      await markExploreDraftRejected(root, session, o.draft, rejected);
    }
    options.push({ ...o, verdict: "rejected", ...(reasons.length ? { reasons } : {}) });
  }

  // The pick's intent record (DX-2 trail, decision record), as a selection ×3 keeps it.
  let record: IntentRecord = (await readPickIntent(root, session, name)) ?? { draft: name, references: [], takes: [], offSystem: [] };
  record = { ...record, asked: set.prompt };
  for (const o of options) {
    const screens = o.screens.map((s) => s.route).join(", ");
    const summary = [o.summary || `option ${o.label}`, screens ? `screens ${screens}` : ""].filter(Boolean).join(" · ");
    const note =
      o.verdict === "rejected"
        ? `rejected${o.reasons?.length ? `: ${o.reasons.join("; ")}` : ""}${o.draft ? ` · explore/${o.draft}` : " · no changes to keep"}`
        : undefined;
    record = withTake(record, note ? { letter: o.label, summary, note } : { letter: o.label, summary });
  }
  record = withPick(record, won, input.why?.trim() || undefined);
  if (criteria?.length) record = withCriteria(record, criteria);
  record = withPickedAt(record, at);
  if (input.step !== undefined) record = withPickedStep(record, input.step);
  await writePickIntent(root, session, name, record);

  const next: OptionSet = {
    ...set,
    options,
    ...(criteria?.length ? { criteria } : {}),
    decided: { picked: won, at, ...(input.why?.trim() ? { why: input.why.trim() } : {}), ...(input.step !== undefined ? { step: input.step } : {}) },
  };
  await writeExploreOptionSet(root, session, name, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** Keep all: every option stays an explore draft set and none is picked. The set is marked kept. */
export async function keepAllOpenOptions(root: string, session: string, name: string): Promise<OptionSet> {
  const set = await readOptionSet(root, session, name);
  if (!set) throw new Error(`No option set ${JSON.stringify(name)}`);
  const next: OptionSet = {
    ...set,
    options: set.options.map((o) => ({ ...o, verdict: "kept" as const })),
    decided: { keptAll: true, at: new Date().toISOString() },
  };
  let record: IntentRecord = (await readPickIntent(root, session, name)) ?? { draft: name, references: [], takes: [], offSystem: [] };
  record = { ...record, asked: set.prompt };
  for (const o of next.options)
    record = withTake(record, { letter: o.label, summary: o.summary || `option ${o.label}`, note: `kept${o.draft ? ` · explore/${o.draft}` : ""}` });
  await writePickIntent(root, session, name, record);
  await writeExploreOptionSet(root, session, name, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
