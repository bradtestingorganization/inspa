/**
 * Scoped mode (#1370): a one-element edit should not be an open-ended task.
 *
 * The edit prompt already carries the element's file, line, props, surrounding source and the
 * tokens, so for an edit on one element (or several elements of one file) the agent runs
 * **scoped**: read and edit tools only, the named files only, a low turn limit. Everything
 * else (a new screen, a build from a design, a plan, options, elements in several files) runs
 * **open**, as before: the agent may search and write anywhere in the project.
 *
 * A scoped run that cannot finish is retried once as the open task, and the result says so
 * (`widened`, and a line in the summary). It cannot finish when the agent says it needs
 * another file (`NEEDS_WIDER_SEARCH: …`), when the turn limit is hit, or when it changed
 * nothing after being refused a file outside its list.
 *
 * Provider-neutral: every adapter calls `runWithModes`; what each can enforce is in its own
 * file and in https://inspa.app/docs/agents.html.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AgentEvent, AgentMode, EditResult, EditTask } from "./adapter.js";
import { openPlanScope } from "./open-run.js";
import { isInside, resolveInside } from "./paths.js";
import { type SharedScreenFile, describeSharedFiles, screenScopeFiles } from "./screen.js";
import type { AgentUsage } from "./types.js";
import { sumUsage } from "./usage.js";

/** Tools a scoped run may use. (`MultiEdit` only exists in older Claude Code builds.) */
export const SCOPED_TOOLS = ["Read", "Edit", "MultiEdit"] as const;
/** Turn limit of a scoped run: read, edit, answer, with room for one correction. */
export const SCOPED_MAX_TURNS = 6;
/** Turn limit of an open run (what every edit had before #1370). */
export const OPEN_MAX_TURNS = 30;
/** What the agent replies when it cannot make the change inside the named files. */
export const WIDER_MARKER = "NEEDS_WIDER_SEARCH";
/** The line added to the summary of an edit that ran again as the open task. */
export const WIDENED_NOTE = "Needed a wider search: the first, scoped run could not finish inside the named files, so the edit ran again on the whole project.";
/** At most this many stylesheets are taken from one file's imports. */
const MAX_STYLESHEETS = 4;

const norm = (f: string) => f.replace(/\\/g, "/").replace(/^\.\//, "");
/** `src/Button.tsx:12:3` → `src/Button.tsx`. */
const fileOf = (src: string) => norm(/^(.+?):\d+(?::\d+)?$/.exec(src.trim())?.[1] ?? src.trim());

/**
 * Files Inspa's own structured prompt lines name: the CSS rule of a state or breakpoint
 * change (`- :hover rule: .btn:hover in src/Button.css`, #265, #395) and the files of an
 * Add variant request (`- add-variant file: …`, `- add-variant stylesheet: …`, #455).
 */
export function promptNamedFiles(prompt: string): string[] {
  const out: string[] = [];
  for (const raw of prompt.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^- (?::[a-z-]+|@media \(.+?\)) rule: .+ in (\S+)$/.exec(line) ?? /^- add-variant (?:file|stylesheet): (.+)$/.exec(line);
    if (m && !out.includes(norm(m[1]!.trim()))) out.push(norm(m[1]!.trim()));
  }
  return out;
}

/**
 * Stylesheets `file` imports by a relative path (`import "./Button.css"`,
 * `import styles from "./Card.module.css"`), that exist inside `cwd`. A component's own
 * stylesheet is where most of its styling lives, so a scoped run may read and edit it.
 */
export function importedStylesheets(cwd: string, file: string): string[] {
  let source: string;
  let abs: string;
  try {
    abs = resolveInside(cwd, file).abs;
    source = readFileSync(abs, "utf8");
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const m of source.matchAll(/^\s*import\s+(?:[\w*\s{},$]+\s+from\s+)?["'](\.{1,2}\/[^"'\n]+\.(?:css|scss|sass|less))["']/gm)) {
    const target = resolve(dirname(abs), m[1]!);
    if (!isInside(cwd, target) || !existsSync(target)) continue;
    const rel = resolveInside(cwd, target).rel;
    if (!out.includes(rel)) out.push(rel);
    if (out.length >= MAX_STYLESHEETS) break;
  }
  return out;
}

/**
 * `files` (root-relative) plus, with `cwd`, the stylesheets each imports (`importedStylesheets`), each once, `files` first.
 * Paths that are absolute or climb out of the project are dropped. The scope of an open run's plan (#1133) and of a
 * screen run (#1138).
 */
export function withStylesheets(files: readonly string[], cwd?: string): string[] {
  const out = files.map(norm).filter((f, i, all) => !!f && !/^([A-Za-z]:|\/)/.test(f) && !f.split("/").includes("..") && all.indexOf(f) === i);
  if (cwd) for (const f of [...out]) for (const css of importedStylesheets(cwd, f)) if (!out.includes(css)) out.push(css);
  return out;
}

/**
 * The files a scoped run of `task` may read and edit (root-relative, forward slashes), or
 * `undefined` when the task must run open.
 *
 * Scoped: a single edit whose elements are all in one file. Its files are that file, the
 * component's definition file for a component-scope edit (#118), the files Inspa's own
 * prompt lines name, and (with `cwd`) the stylesheets those source files import directly.
 * Open: `task.mode === "open"`, an option (`variant`), a build from a Figma frame or a
 * reference image, a run with a component inventory, an approved plan, drawn marks, or
 * elements in more than one file.
 *
 * One part of a parallel multi-select (`task.part`, #1367) is scoped to the files of all its
 * elements, however many files that is: the other parts are editing the rest of the selection.
 */
export function scopedFiles(task: EditTask, cwd?: string): string[] | undefined {
  // An open run with a plan (#1133) is scoped to the plan's files, before any rule below: it was sent with no selection.
  if (task.openRun?.plan?.items.length && task.mode !== "open") return openPlanScope(task.openRun.plan, cwd);
  if (task.openRun) return undefined;
  if (task.mode === "open") return undefined;
  if (task.variant !== undefined || task.figma || task.components?.length || task.plan || task.images?.length || task.context.marks?.length) {
    return undefined;
  }
  // A screen run (#1138): the page, its exclusive imports and their stylesheets; never the router or a layout.
  // An element target outside the screen's own files (a shell element) keeps the element path below.
  const screen = task.context.screen;
  if (screen && !task.part && !task.context.also?.length && screenScopeFiles(screen).includes(norm(task.context.target.file))) {
    const files = screenScopeFiles(screen, cwd);
    for (const f of promptNamedFiles(task.prompt)) if (!files.includes(f)) files.push(f);
    return files;
  }
  const targets = [...new Set([task.context.target.file, ...(task.context.also ?? []).map((a) => a.target.file)].map(norm))];
  if (!targets.length || (targets.length !== 1 && !task.part) || targets.some((t) => !t)) return undefined;
  // A path that is absolute or climbs out of the project is never a scoped file (the open guard refuses it).
  if (targets.some((t) => /^([A-Za-z]:|\/)/.test(t) || t.split("/").includes(".."))) return undefined;
  const files = [...targets];
  const add = (f: string) => {
    if (f && !files.includes(f)) files.push(f);
  };
  // The definition file of a component-scope edit (#118), the primary's or another element's (#1368).
  for (const scope of [task.context.scope, ...(task.context.also ?? []).map((a) => a.scope)]) {
    if (scope?.kind === "component" && scope.definition) add(fileOf(scope.definition));
  }
  const sources = [...files];
  for (const f of promptNamedFiles(task.prompt)) add(f);
  if (cwd) for (const f of sources) for (const css of importedStylesheets(cwd, f)) add(css);
  return files;
}

/** `scoped` when `scopedFiles` gives a list, else `open`. */
export function editModeFor(task: EditTask, cwd?: string): AgentMode {
  return scopedFiles(task, cwd) ? "scoped" : "open";
}

/** The prompt lines that tell the agent its limits in a scoped run (after the request, before the element). */
export function scopedInstructions(files: readonly string[]): string[] {
  return [
    `This is a scoped edit. You may read and edit only ${files.length === 1 ? "this file" : "these files"}: ${files.join(", ")}.`,
    "The element's source and the design tokens are below, so do not search the project or open other files.",
    `If the change cannot be made well inside ${files.length === 1 ? "that file" : "those files"}, change nothing and reply with exactly one line:`,
    `${WIDER_MARKER}: <the file or the thing you need>`,
    "",
  ];
}

/** What a scoped run left behind, for the open run that follows it. */
export interface WiderRetry {
  /** Why the scoped run could not finish. */
  reason: string;
  /** Files the scoped run had already edited (it may have left them half done). */
  wrote: string[];
  /** A screen run (#1138): the files other screens share, which the open run should still leave alone if it can. */
  shared?: SharedScreenFile[];
}

/** The prompt lines that tell the open run it follows a scoped run that could not finish. */
export function widerInstructions(retry: WiderRetry): string[] {
  return [
    `A first attempt limited to the element's own files could not finish (${retry.reason}). You now have the whole project: search and read what you need.`,
    ...(retry.wrote.length
      ? [
          `That attempt already edited ${retry.wrote.join(", ")} and may have left ${retry.wrote.length === 1 ? "it" : "them"} half done: check the current state first, and do not apply the same change twice.`,
        ]
      : []),
    ...(retry.shared?.length
      ? [
          `These files are shared with other screens: ${describeSharedFiles(retry.shared)}. A change to them shows on every screen that uses them, so change them only as far as the request needs.`,
        ]
      : []),
    "",
  ];
}

/** The reason after `NEEDS_WIDER_SEARCH` in an agent's reply, or undefined when it did not ask. */
export function widerReason(reply: string): string | undefined {
  const m = new RegExp(`${WIDER_MARKER}\\s*:?[ \\t]*([^\\n]*)`).exec(reply);
  if (!m) return undefined;
  return m[1]!.trim().replace(/[.\s]+$/, "") || "it needs a file outside the named ones";
}

/** Thrown by an adapter's scoped attempt that hit its turn limit, or was refused and changed nothing. */
export class ScopedRunIncomplete extends Error {
  override readonly name = "ScopedRunIncomplete";
  constructor(
    readonly reason: string,
    /** Files the attempt had already edited. */
    readonly wrote: string[] = [],
    readonly usage?: AgentUsage,
  ) {
    super(`The scoped run could not finish: ${reason}`);
  }
}

/**
 * One part of a parallel multi-select (#1367) could not be made inside its own files. The part
 * fails (it is never widened: the other parts are editing the rest); `message` is what the
 * designer reads next to the file.
 */
export class PartIncomplete extends Error {
  override readonly name = "PartIncomplete";
  constructor(
    readonly reason: string,
    readonly files: readonly string[],
    /** Files the run had already edited. */
    readonly wrote: string[] = [],
  ) {
    super(`This part could not be made inside ${files.join(", ") || "its own files"}: ${reason}. It was left unchanged.`);
  }
}

/** One run of the agent, as `runWithModes` asks an adapter for it. */
export interface ModeAttempt {
  mode: AgentMode;
  /** Scoped: the only files the run may read and edit. */
  files?: string[];
  /** Open, after a scoped run that could not finish. */
  retry?: WiderRetry;
}

/**
 * Run `task` in the mode it calls for (#1370): scoped when `scopedFiles` allows it, with one
 * retry as the open task when the scoped run asks for a wider search or cannot finish.
 * `attempt` is the adapter's single run; the result carries `mode` and, after a retry, `widened`.
 */
export async function runWithModes(
  task: EditTask,
  opts: { cwd: string; signal?: AbortSignal | undefined; onEvent?: ((event: AgentEvent) => void) | undefined },
  attempt: (a: ModeAttempt) => Promise<EditResult>,
): Promise<EditResult> {
  const files = scopedFiles(task, opts.cwd);
  if (task.part) return runPart(files, opts, attempt);
  if (!files) return { ...(await attempt({ mode: "open" })), mode: "open" };
  let retry: WiderRetry;
  let spent: AgentUsage | undefined;
  try {
    const result = await attempt({ mode: "scoped", files });
    const reason = widerReason(`${result.headline ?? ""}\n${result.summary}`);
    if (reason === undefined) return { ...result, mode: "scoped" };
    retry = { reason, wrote: result.changedFiles, ...sharedOf(task) };
    spent = result.usage;
  } catch (err) {
    if (!(err instanceof ScopedRunIncomplete) || opts.signal?.aborted) throw err;
    retry = { reason: err.reason, wrote: err.wrote, ...sharedOf(task) };
    spent = err.usage;
  }
  opts.onEvent?.({ type: "status", message: `Needs a wider search (${retry.reason}); running again on the whole project` });
  const result = await attempt({ mode: "open", retry });
  const usage = sumUsage([spent, result.usage]);
  const { usage: _dropped, ...rest } = result;
  return {
    ...rest,
    changedFiles: [...new Set([...retry.wrote, ...result.changedFiles])].sort(),
    summary: `${result.summary}\n\n${WIDENED_NOTE}`,
    ...(usage ? { usage } : {}),
    mode: "open",
    widened: true,
  };
}

/** A screen run's shared files, for its open retry (#1138). */
function sharedOf(task: EditTask): { shared?: SharedScreenFile[] } {
  return task.context.screen?.shared.length ? { shared: task.context.screen.shared } : {};
}

/** One part of a parallel multi-select (#1367): scoped, and a run that cannot finish fails the part. */
async function runPart(
  files: string[] | undefined,
  opts: { signal?: AbortSignal | undefined },
  attempt: (a: ModeAttempt) => Promise<EditResult>,
): Promise<EditResult> {
  if (!files) throw new PartIncomplete("the request cannot be limited to these files", []);
  let result: EditResult;
  try {
    result = await attempt({ mode: "scoped", files });
  } catch (err) {
    if (!(err instanceof ScopedRunIncomplete) || opts.signal?.aborted) throw err;
    throw new PartIncomplete(err.reason, files, err.wrote);
  }
  const reason = widerReason(`${result.headline ?? ""}\n${result.summary}`);
  if (reason !== undefined) throw new PartIncomplete(/^it /.test(reason) ? reason : `it needs ${reason}`, files, result.changedFiles);
  return { ...result, mode: "scoped" };
}
