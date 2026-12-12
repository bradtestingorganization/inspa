/**
 * Parallel multi-select (#1367): which agent calls a multi-select edit runs as, and running them.
 *
 * One agent call for a whole multi-selection is serial: the agent reads and edits each site in
 * turn, so the time grows with the number of elements. Instead the selected elements are grouped
 * by source file. The elements of one file stay in one call; different files get one call each,
 * and `runEdit` runs the calls at the same time (at most `MAX_PARALLEL_GROUPS`), each limited to
 * its own files by scoped mode (#1370: `task.part` makes `scopedFiles` and `runWithModes` keep a
 * call inside its files, with no retry on the whole project).
 *
 * Two files whose calls would share a file (the same stylesheet, a rule the prompt names) are put
 * in one call, so no two calls ever write the same file.
 *
 * All calls land as one result: `runEdit` emits one `done`, so the caller records one session
 * step with one undo. A call that fails has its files put back and the others stay (`partial`).
 */
import { basename } from "node:path";
import { scopedFiles } from "@inspa/agents";
import type { AgentAdapter, AgentEvent, EditContext, EditResult, EditScopeContext, EditTask, WriteExpectation } from "../agent/types.js";
import { MAX_SELECTED, type AlsoSelected, type EditGroupResult, type Selection } from "./events.js";
import type { GroupTiming } from "./timing.js";
import { plainLocation, resolveSource } from "../source-resolve.js";

/** At most this many agent calls of one change run at the same time. */
export const MAX_PARALLEL_GROUPS = 4;

/** One agent call of a parallel multi-select: the selected elements of one source file. */
export interface EditGroup {
  /** The file of the call's first element, root-relative: what progress and the timing name. */
  file: string;
  /** Every file the call may read and edit (`scopedFiles`): its elements' files and their stylesheets. */
  files: string[];
  /** The call's elements as a selection: the first is its target, the rest its `also`. */
  selection: Selection;
  /** How many of the selected elements the call covers. */
  elements: number;
}

const norm = (f: string) => f.replace(/\\/g, "/").replace(/^\.\//, "");

/** The `scope` part of the agent context for one element (see `scopeContext` in run.ts for the primary). */
export function elementScope(e: Pick<AlsoSelected, "src" | "component" | "scope" | "definition" | "usage" | "uses">): EditScopeContext | undefined {
  if (!e.scope) return undefined;
  const out: EditScopeContext = { kind: e.scope };
  if (e.component) out.component = e.component;
  if (e.scope === "instance") {
    out.instance = e.src;
    if (e.definition) out.definition = e.definition;
  } else {
    out.definition = e.src;
    if (e.usage) out.instance = e.usage;
  }
  if (typeof e.uses === "number") out.uses = e.uses;
  return out;
}

/** The selection's elements, the primary first: no duplicates, at most `MAX_SELECTED`. */
function elementsOf(selection: Selection): AlsoSelected[] {
  const { also, count: _count, styles: _styles, ...primary } = selection;
  const out: AlsoSelected[] = [primary];
  const seen = new Set([selection.src]);
  for (const a of also ?? []) {
    if (out.length >= MAX_SELECTED) break;
    if (seen.has(a.src)) continue;
    seen.add(a.src);
    out.push(a);
  }
  return out;
}

/**
 * Group a multi-selection by source file (#1367). Returns one group per agent call, the
 * primary's first; fewer than two groups means the edit runs as one call, as before.
 *
 * Files that cannot be kept apart end up in one group: a file both calls could write (a shared
 * stylesheet, a rule the prompt names). A selection with a path that cannot be scoped gives `[]`.
 */
export function planGroups(root: string, selection: Selection, prompt: string): EditGroup[] {
  const elements = elementsOf(selection);
  if (elements.length < 2) return [];
  let buckets: Array<{ elements: Array<{ at: number; el: AlsoSelected }>; files: string[] }> = [];
  const byFile = new Map<string, number>();
  try {
    elements.forEach((el, at) => {
      const file = norm(resolveSource(root, el.src).file);
      let i = byFile.get(file);
      if (i === undefined) {
        i = buckets.length;
        byFile.set(file, i);
        buckets.push({ elements: [], files: [] });
      }
      buckets[i]!.elements.push({ at, el });
    });
  } catch {
    return [];
  }
  for (const b of buckets) {
    const files = scopedFiles(
      taskOf(
        root,
        b.elements.map((e) => e.el),
        prompt,
      ),
      root,
    );
    if (!files) return [];
    b.files = files;
  }
  // Calls that could write the same file become one call (repeat until none overlap).
  for (let merged = true; merged; ) {
    merged = false;
    outer: for (let i = 0; i < buckets.length; i++) {
      for (let j = i + 1; j < buckets.length; j++) {
        if (!buckets[i]!.files.some((f) => buckets[j]!.files.includes(f))) continue;
        const a = buckets[i]!;
        const b = buckets[j]!;
        a.elements = [...a.elements, ...b.elements].sort((x, y) => x.at - y.at);
        a.files = [...new Set([...a.files, ...b.files])];
        buckets = buckets.filter((_, k) => k !== j);
        merged = true;
        break outer;
      }
    }
  }
  if (buckets.length < 2) return [];
  return buckets.map((b) => {
    const [first, ...rest] = b.elements.map((e) => e.el);
    // The original primary keeps what only it carries (its computed styles).
    const head: Selection = b.elements[0]!.at === 0 && selection.styles ? { ...first!, styles: selection.styles } : { ...first! };
    return {
      file: norm(resolveSource(root, first!.src).file),
      files: b.files,
      selection: rest.length ? { ...head, also: rest } : head,
      elements: b.elements.length,
    };
  });
}

/** A minimal task for `scopedFiles`: where the elements are and which of them are component definitions. */
function taskOf(root: string, elements: AlsoSelected[], prompt: string): EditTask {
  const [first, ...rest] = elements;
  const context: EditContext = { target: plainLocation(resolveSource(root, first!.src)) };
  const scope = elementScope(first!);
  if (scope) context.scope = scope;
  if (rest.length) {
    context.also = rest.map((e) => {
      const s = elementScope(e);
      return { target: plainLocation(resolveSource(root, e.src)), ...(s ? { scope: s } : {}) };
    });
  }
  return { prompt, context, part: { index: 0, of: 2, otherFiles: [] } };
}

/** `<Tag> at src/File.tsx:12…:`: the head of one element's block in a design-canvas prompt (ui/design.ts). */
const BLOCK_HEAD = /^<[^>\s]+> at (\S+?):\d+(?::\d+)?(?: \(.*\))?:$/;

/**
 * The prompt one call gets (#1367). A design-canvas prompt has one block per element
 * (`<Button> at src/Page.tsx:12:` then its `- prop: value` lines); the blocks of elements that
 * other calls handle are left out, so a call never sees changes it must not make. Anything else
 * (a typed request) is passed on unchanged.
 */
export function partPrompt(prompt: string, group: EditGroup, groups: readonly EditGroup[]): string {
  const mine = new Set(group.files);
  const theirs = new Set(
    groups
      .filter((g) => g !== group)
      .flatMap((g) => g.files)
      .filter((f) => !mine.has(f)),
  );
  if (!theirs.size) return prompt;
  return prompt
    .split(/\n{2,}/)
    .filter((block) => {
      const head = BLOCK_HEAD.exec(block.split("\n", 1)[0]!.trim());
      return !head || !theirs.has(norm(head[1]!));
    })
    .join("\n\n");
}

/** One call, ready to run: its group and the agent context built for it. */
export interface PartRun {
  group: EditGroup;
  context: EditContext;
}

/** What one call did. Never thrown: a failed call is `ok: false` with its `error`. */
export interface PartOutcome {
  group: EditGroup;
  ok: boolean;
  result?: EditResult;
  /** What made the call fail (the agent's error, or Inspa's own check afterwards). */
  error?: unknown;
  /** The failure in words, for the designer. */
  message?: string;
  /** Files the call said it changed (its `file-changed` events and its result), root-relative. */
  reported: string[];
  /** Milliseconds after the edit was queued. */
  startedMs: number;
  firstToolMs?: number;
  firstWriteMs?: number;
  finishedMs: number;
}

export interface RunPartsOptions {
  agent: AgentAdapter;
  root: string;
  parts: PartRun[];
  /** The task of call `index` (its prompt, context, history, rules and `part`). */
  taskFor(part: PartRun, index: number): EditTask;
  signal: AbortSignal;
  /** Milliseconds since the edit was queued. */
  since(): number;
  /** A call started or ended. */
  onGroup(index: number, state: "running" | "done" | "failed", message?: string): void;
  /** A call's progress event. */
  onEvent(index: number, event: AgentEvent): void;
  /** Tool names that write a file. */
  isWrite(tool: string): boolean;
  /** The landing check (#1592): call `index`'s agent is about to write `file` (`RunOptions.beforeWrite`). */
  beforeWrite?(index: number, file: string, expect?: WriteExpectation): void;
  /** #1780: call `index`'s write tool call on `file` has finished (`RunOptions.afterWrite`). */
  afterWrite?(index: number, file: string): void;
  /** Default `MAX_PARALLEL_GROUPS`. */
  limit?: number;
}

/**
 * Run every call, at most `limit` at a time. Resolves when all have ended, with one outcome per
 * call in order; a failed call does not stop the others. When `signal` aborts, every call is
 * aborted with it and their outcomes are failures (the caller reports the cancel).
 */
export async function runParts(opts: RunPartsOptions): Promise<PartOutcome[]> {
  const outcomes: PartOutcome[] = new Array<PartOutcome>(opts.parts.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      const part = opts.parts[index];
      if (!part) return;
      outcomes[index] = await runPart(opts, part, index);
    }
  };
  const limit = Math.max(1, Math.min(opts.limit ?? MAX_PARALLEL_GROUPS, opts.parts.length));
  await Promise.all(Array.from({ length: limit }, worker));
  return outcomes;
}

async function runPart(opts: RunPartsOptions, part: PartRun, index: number): Promise<PartOutcome> {
  const reported = new Set<string>();
  const out: PartOutcome = { group: part.group, ok: false, reported: [], startedMs: opts.since(), finishedMs: 0 };
  if (opts.signal.aborted) return { ...out, finishedMs: opts.since(), error: opts.signal.reason, message: "Cancelled before it started" };
  opts.onGroup(index, "running");
  try {
    const result = await opts.agent.run(opts.taskFor(part, index), {
      cwd: opts.root,
      signal: opts.signal,
      ...(opts.beforeWrite ? { beforeWrite: (file: string, expect?: WriteExpectation) => opts.beforeWrite!(index, file, expect) } : {}),
      ...(opts.afterWrite ? { afterWrite: (file: string) => opts.afterWrite!(index, file) } : {}),
      onEvent: (event) => {
        if (opts.signal.aborted) return;
        if (event.type === "tool" || event.type === "file-changed") out.firstToolMs ??= opts.since();
        if (event.type === "file-changed" || (event.type === "tool" && opts.isWrite(event.tool))) out.firstWriteMs ??= opts.since();
        if (event.type === "file-changed") reported.add(norm(event.file));
        opts.onEvent(index, event);
      },
    });
    for (const f of result.changedFiles) reported.add(norm(f));
    out.ok = true;
    out.result = result;
  } catch (err) {
    out.error = err;
    out.message = err instanceof Error ? err.message : String(err);
    // A scoped run that could not finish says what it had already written (adapters wrap it as the `cause`).
    for (const e of [err, (err as { cause?: unknown } | null)?.cause]) {
      const wrote = (e as { wrote?: unknown } | null)?.wrote;
      if (Array.isArray(wrote)) for (const f of wrote) if (typeof f === "string") reported.add(norm(f));
    }
  }
  out.finishedMs = opts.since();
  out.reported = [...reported].sort();
  if (!opts.signal.aborted) opts.onGroup(index, out.ok ? "done" : "failed", out.ok ? out.result?.summary : out.message);
  return out;
}

/**
 * Hold every call to its own files (#1367), after they have all ended. A call that changed a
 * file outside its list fails; when that file is another call's, that call fails too (its file
 * no longer holds only its own work). Returns the files to put back: every failed call's files
 * and the files an offending call changed that belong to no call. Mutates `outcomes`.
 */
export function confineParts(outcomes: PartOutcome[]): { revert: string[] } {
  const owner = new Map<string, number>();
  outcomes.forEach((o, i) => o.group.files.forEach((f) => owner.set(f, i)));
  const fail = (i: number, message: string) => {
    const o = outcomes[i]!;
    if (!o.ok) return;
    o.ok = false;
    o.message = message;
    o.error = new Error(message);
  };
  const stray = new Set<string>();
  outcomes.forEach((o, i) => {
    const outside = o.reported.filter((f) => !o.group.files.includes(f));
    if (!outside.length) return;
    fail(
      i,
      `It changed ${outside.join(", ")}, outside its own ${o.group.files.length === 1 ? "file" : "files"} (${o.group.files.join(", ")}). Its changes were put back.`,
    );
    for (const f of outside) {
      const j = owner.get(f);
      if (j === undefined) stray.add(f);
      else if (j !== i) fail(j, `The run for ${basename(o.group.file)} also changed ${f}, so this part was put back.`);
    }
  });
  const revert = new Set(stray);
  for (const o of outcomes) if (!o.ok) for (const f of o.group.files) revert.add(f);
  return { revert: [...revert].sort() };
}

/** What the `done` event says about each call. `landed`: the files that are in the result. */
export function groupResults(outcomes: readonly PartOutcome[], landed: readonly string[]): EditGroupResult[] {
  return outcomes.map((o) => ({
    file: o.group.file,
    elements: o.group.elements,
    ok: o.ok,
    changed: o.ok ? landed.filter((f) => o.group.files.includes(f)) : [],
    ...(o.ok && o.result?.summary ? { summary: o.result.summary } : {}),
    ...(!o.ok ? { error: o.message ?? "The agent failed" } : {}),
    durationMs: Math.max(0, o.finishedMs - o.startedMs),
  }));
}

/** Each call's part of the edit's timing (#1372). */
export function timingGroups(outcomes: readonly PartOutcome[]): GroupTiming[] {
  return outcomes.map((o) => ({ file: o.group.file, elements: o.group.elements, startedMs: o.startedMs, finishedMs: o.finishedMs, ok: o.ok }));
}

/**
 * The summary of a change made by several calls: how many files landed, the files that were
 * left unchanged and why, then each call's own summary.
 */
export function groupsSummary(outcomes: readonly PartOutcome[]): { summary: string; headline?: string } {
  const ok = outcomes.filter((o) => o.ok);
  const failed = outcomes.filter((o) => !o.ok);
  const lines: string[] = [];
  if (failed.length) {
    lines.push(`${ok.length} of ${outcomes.length} files changed. Left unchanged: ${failed.map((o) => basename(o.group.file)).join(", ")}.`);
    for (const o of failed) lines.push(`${o.group.file}: ${o.message ?? "the agent failed"}`);
  } else {
    lines.push(`Changed ${outcomes.length} files with ${outcomes.length} agent runs at the same time, one per file.`);
  }
  for (const o of ok) if (o.result?.summary) lines.push(`${o.group.file}: ${o.result.summary}`);
  const first = ok[0]?.result?.headline;
  const headline = failed.length
    ? `Changed ${ok.length} of ${outcomes.length} files; ${failed.map((o) => basename(o.group.file)).join(", ")} left unchanged`
    : first;
  return { summary: lines.join("\n"), ...(headline ? { headline } : {}) };
}
