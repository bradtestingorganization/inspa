/**
 * The prompt thread (#256): the Prompt tab shows the session's prompts as a conversation,
 * each with its streamed progress and its result. The server keeps the thread for the run
 * (`GET /api/session/thread`, see the CLI's thread.ts), so it survives a UI reload; this
 * reducer merges that list with the edit running in this tab, whose events arrive first.
 */
import { parseEditTiming, type EditTiming } from "@inspa/core/timing";
import type { FileDiff, Finding } from "./api.js";
import { type EditGroup } from "./editGroups.js";
import { parseImages, type PromptImage } from "./images.js";

/** What an entry's edit ran on: the edit API's selection fields (so Retry reruns it exactly). */
export interface ThreadSelection {
  src: string;
  component?: string;
  usage?: string;
  scope?: "instance" | "component";
  definition?: string;
  uses?: number;
  props?: Record<string, unknown>;
  /**
   * Multi-select (#257): the other selected elements, so Retry reruns the edit on all of them.
   * Their components (#1368): one with `scope: "component"` is a component edited at its definition.
   */
  also?: Array<{
    src: string;
    component?: string;
    usage?: string;
    props?: Record<string, unknown>;
    scope?: "instance" | "component";
    definition?: string;
    uses?: number;
  }>;
}

export type ThreadStatus = "running" | "done" | "error" | "stopped";

export interface ThreadEntry {
  /** The server's entry id (`t1`, …), or `local-N` until the stream names it. */
  id: string;
  prompt: string;
  selection: ThreadSelection;
  status: ThreadStatus;
  progress: string[];
  summary?: string;
  /** One plain-language line (#334), shown before the summary. */
  headline?: string;
  error?: string;
  reason?: string;
  files: string[];
  findings?: Finding[];
  /** Only for an edit this tab ran (the server doesn't keep diffs). */
  diffs?: FileDiff[];
  durationMs?: number;
  /** How the edit ran and where its time went (#1494), when the list carries it; otherwise the entry's step has it. */
  timing?: EditTiming;
  /** The session step the edit made, while it exists. */
  step?: number;
  /** That step is undone (after the current step). */
  undone?: boolean;
  replaces?: string;
  replacedBy?: string;
  startedAt?: string;
  /** Reference images (#269) sent with the prompt. */
  images?: PromptImage[];
  /**
   * Parallel multi-select (#1367): the change's agent calls, one per file, with what each is doing
   * (while running) or did. Only for an edit this tab ran.
   */
  groups?: EditGroup[];
  /**
   * A call failed and the others landed (#1367): `ask` until the designer chose to keep what
   * landed (`kept`). Discarding undoes the step. Only for an edit this tab ran.
   */
  partial?: "ask" | "kept";
}

/** Keep only well-formed entries from the server's JSON. */
export function parseThread(v: unknown): ThreadEntry[] {
  if (!v || typeof v !== "object") return [];
  const list = (v as { entries?: unknown }).entries;
  if (!Array.isArray(list)) return [];
  const str = (x: unknown) => (typeof x === "string" ? x : undefined);
  const out: ThreadEntry[] = [];
  for (const raw of list as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const sel = r.selection as Record<string, unknown> | undefined;
    const status = r.status;
    if (typeof r.id !== "string" || typeof r.prompt !== "string" || !sel || typeof sel.src !== "string") continue;
    if (status !== "running" && status !== "done" && status !== "error" && status !== "stopped") continue;
    const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
    const selection: ThreadSelection = { src: sel.src };
    if (typeof sel.component === "string") selection.component = sel.component;
    if (typeof sel.usage === "string") selection.usage = sel.usage;
    if (sel.scope === "instance" || sel.scope === "component") selection.scope = sel.scope;
    if (typeof sel.definition === "string") selection.definition = sel.definition;
    if (typeof sel.uses === "number") selection.uses = sel.uses;
    if (sel.props && typeof sel.props === "object" && !Array.isArray(sel.props)) selection.props = sel.props as Record<string, unknown>;
    if (Array.isArray(sel.also)) {
      const also = (sel.also as unknown[]).flatMap((a) => {
        if (!a || typeof a !== "object" || typeof (a as { src?: unknown }).src !== "string") return [];
        const x = a as Record<string, unknown>;
        return [
          {
            src: x.src as string,
            ...(typeof x.component === "string" ? { component: x.component } : {}),
            ...(typeof x.usage === "string" ? { usage: x.usage } : {}),
            // Their components (#1368): kept so Retry reruns the edit on the same definitions.
            ...(x.scope === "instance" || x.scope === "component" ? { scope: x.scope as "instance" | "component" } : {}),
            ...(typeof x.definition === "string" ? { definition: x.definition } : {}),
            ...(typeof x.uses === "number" ? { uses: x.uses } : {}),
          },
        ];
      });
      if (also.length) selection.also = also;
    }
    const e: ThreadEntry = { id: r.id, prompt: r.prompt, selection, status, progress: strings(r.progress), files: strings(r.files) };
    for (const k of ["summary", "headline", "error", "reason", "replaces", "replacedBy", "startedAt"] as const) {
      const s = str(r[k]);
      if (s !== undefined) e[k] = s;
    }
    if (Array.isArray(r.findings)) e.findings = r.findings as Finding[];
    if (typeof r.durationMs === "number") e.durationMs = r.durationMs;
    const timing = parseEditTiming(r.timing);
    if (timing) e.timing = timing;
    if (typeof r.step === "number") e.step = r.step;
    if (r.undone === true) e.undone = true;
    const images = parseImages(r.images);
    if (images) e.images = images;
    out.push(e);
  }
  return out;
}
