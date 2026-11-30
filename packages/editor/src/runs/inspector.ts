/**
 * The run inspector's words (#610, E11 RN-3 "Click: inspector opens on the run (plan, leash, cost, terminal…)", drawn in
 * master doc › v2 screens › C05): pure, so the panel and its tests read the same lines. A section shows only what the
 * run carried; nothing is made up while the engine doesn't send it (#443, #444). No git words (Decisions 29 Nov).
 *
 * A draft file's run (SY-3) names no file, step or cost, and shows no streamed steps or terminal; the "I ship code"
 * setting alone adds the terminal (Decisions 29 Nov, Files not modes, which retired C05's "Pro" badge).
 */
import { needsYou, runCost, STATE_WORD, type Run } from "./store.js";

export interface RunInspectorModel {
  /** The prompt: the header's one line. */
  title: string;
  /** "Run · fake · InvoiceTable.tsx · Landed": the muted line under it. */
  src: string;
  /**
   * The agent's plan when it proposed one (Plan first), else the steps as they streamed ("Steps": a log is not a plan).
   * `count` is "step 2 of 3" when the engine said.
   */
  plan?: { title: "Plan" | "Steps"; count?: string; items: string[] };
  /** The files the run changed (repo files only). */
  changed?: string[];
  /** The leash it was sent with, in words ("Visual only"). */
  leash?: string;
  /** Agent and cost: what is known of each. */
  agent?: string;
  cost?: string;
  /** Show terminal: only with "I ship code" on, and only when there is something to show. */
  terminal: boolean;
}

export function runInspector(run: Run, opts: { simple?: boolean; shipCode?: boolean } = {}): RunInspectorModel {
  const simple = !!opts.simple;
  const word = needsYou(run) ? "Needs you" : STATE_WORD[run.state];
  const src = ["Run", run.agent, simple ? "" : run.file, word].filter(Boolean).join(" · ");
  const count = !simple && run.step && run.parts ? `step ${run.step} of ${run.parts}` : undefined;
  const log = simple ? [] : (run.log ?? []).filter((l) => l.trim());
  const plan = run.plan?.steps.length
    ? { title: "Plan" as const, items: run.plan.steps, ...(count ? { count } : {}) }
    : log.length
      ? { title: "Steps" as const, items: log, ...(count ? { count } : {}) }
      : undefined;
  const cost = simple ? null : runCost(run);
  return {
    title: run.prompt,
    src,
    ...(plan ? { plan } : {}),
    ...(!simple && run.changed?.length ? { changed: run.changed } : {}),
    ...(run.leash ? { leash: run.leash } : {}),
    ...(run.agent ? { agent: run.agent } : {}),
    ...(cost ? { cost } : {}),
    terminal: !simple && !!opts.shipCode && log.length > 0,
  };
}
