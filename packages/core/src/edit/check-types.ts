/**
 * The check pass's type check (#1143, master doc › PM-Specs-QH › QH-1; E15 › RN-11 Check pass). After an agent step
 * writes, the project's TypeScript looks at the step's changed files; an error that is **new since `before`** is a
 * blocking finding, so the agent is sent back once with the compiler's message (as any blocking finding is). Errors the
 * files already had never block, nor do errors the step's change makes in files it did not touch (that's a build, not
 * a step check).
 *
 * - A step that changed no `.ts`/`.tsx` file (a JS-only project included) is not checked: no finding.
 * - A changed TypeScript file with no tsconfig that covers it, or a check over the budget (4 s), gives one non-blocking
 *   "couldn't check types" finding; the check is never the reason a step fails.
 * - Fast path: one program over the files as they are now (the step's files read from `after`, lib and the rest from
 *   disk). No error in the step's files (the usual case) and it is done. Only when there is one is the program built
 *   again over `before` (reusing the first's parsed files), to tell new errors from old ones. Errors are matched by
 *   file, code and message, never by line: the step moves lines.
 *
 * It is a {@link CheckCritic}: its findings are `kind: "critic"` with `by: "typescript"` (the protocol has no kind of
 * its own for it yet; the run card shows them as a critic's finding with the compiler's message).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { CheckFinding } from "@inspa/protocol";
import ts = require("typescript");
import type { CheckCritic, CheckInput } from "./check-pass.js";

/** The name on its findings (`by`). */
export const TYPE_CHECK_NAME = "typescript";
/** The most one type check may take (RN-11's per-step budget). */
export const TYPE_CHECK_BUDGET_MS = 4000;
/** The most type-error findings one look keeps. */
const MAX_TYPE_FINDINGS = 10;
const MAX_LINE = 480;

const TS_FILE = /\.(?:[cm]?ts|tsx)$/i;
const DTS_FILE = /\.d\.[cm]?ts$/i;

export interface TypeCheckOptions {
  /** The budget in ms (default {@link TYPE_CHECK_BUDGET_MS}). */
  budgetMs?: number;
  /** For tests: the clock. */
  now?: () => number;
  /** How long the check's thread is kept once idle, in ms (default {@link TYPE_CHECK_IDLE_MS}). */
  idleMs?: number;
}

const slash = (p: string) => p.replace(/\\/g, "/");

/** One line, at most {@link MAX_LINE} characters. */
function oneLine(text: string): string {
  const t = text.replace(/\s*[\r\n]+\s*/g, " ").trim() || "Type error";
  return t.length > MAX_LINE ? `${t.slice(0, MAX_LINE - 1).trimEnd()}…` : t;
}

interface Project {
  /** The tsconfig it was read from. */
  config: string;
  options: ts.CompilerOptions;
  fileNames: string[];
  refs?: readonly ts.ProjectReference[];
}

/** The parsed tsconfig at `path`, or undefined when it can't be read. */
function parseConfig(path: string): Project | undefined {
  const read = ts.readConfigFile(path, ts.sys.readFile);
  if (read.error) return undefined;
  const cmd = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(path), undefined, path);
  return { config: path, options: cmd.options, fileNames: cmd.fileNames, ...(cmd.projectReferences ? { refs: cmd.projectReferences } : {}) };
}

/**
 * The tsconfig project that covers `file` (absolute): the nearest `tsconfig.json` from the file up to the root; a
 * solution-style one (`files: []` and `references`, as Vite's templates write) is walked to the reference that
 * includes the file.
 */
export function projectFor(root: string, file: string): Project | undefined {
  const want = slash(resolve(file));
  const covers = (p: Project) => p.fileNames.some((f) => slash(resolve(f)) === want);
  let dir = dirname(want);
  const top = resolve(root);
  for (;;) {
    const config = join(dir, "tsconfig.json");
    if (existsSync(config)) {
      const p = parseConfig(config);
      if (p && covers(p)) return p;
      for (const ref of p?.refs ?? []) {
        const path = ts.resolveProjectReferencePath(ref);
        const sub = existsSync(path) ? parseConfig(path) : undefined;
        if (sub && covers(sub)) return sub;
      }
      // A config that doesn't cover the file: a new file the step made is still checked with it, if it is in its folder tree.
      if (p?.refs?.length && !p.fileNames.length) return undefined;
      if (p) return { config: p.config, options: p.options, fileNames: [...p.fileNames, file] };
    }
    if (dir === top || dirname(dir) === dir) return undefined;
    dir = dirname(dir);
  }
}

/**
 * Parsed files kept between looks (the lib and the project's `node_modules` types are most of a program's cost), keyed
 * by path and language version, reused while the text is the same. Bounded: cleared when it grows past
 * {@link MAX_CACHED_FILES}.
 */
const parsed = new Map<string, { text: string; sf: ts.SourceFile }>();
const MAX_CACHED_FILES = 4000;

function sourceFile(name: string, text: string, lang: ts.ScriptTarget | ts.CreateSourceFileOptions): ts.SourceFile {
  const key = `${typeof lang === "object" ? `${lang.languageVersion}:${lang.impliedNodeFormat ?? ""}` : lang}\0${name}`;
  const hit = parsed.get(key);
  if (hit && hit.text === text) return hit.sf;
  if (parsed.size >= MAX_CACHED_FILES) {
    parsed.clear();
    vendored.clear();
    lastProgram.clear();
  }
  const sf = ts.createSourceFile(name, text, lang, false);
  parsed.set(key, { text, sf });
  return sf;
}

/** A file that is not the project's own (a dependency's types, TypeScript's lib): read once, never edited by a step. */
const VENDORED = /\/node_modules\//;

/** A host that reads the step's files from `contents` (missing there: the file does not exist), the rest from disk. */
function overlayHost(options: ts.CompilerOptions, contents: ReadonlyMap<string, string | undefined>): ts.CompilerHost {
  const host = ts.createCompilerHost(options, true);
  const own = (name: string) => slash(resolve(name));
  const { readFile, fileExists } = host;
  host.readFile = (name) => (contents.has(own(name)) ? contents.get(own(name)) : readFile.call(host, name));
  host.fileExists = (name) => (contents.has(own(name)) ? contents.get(own(name)) !== undefined : fileExists.call(host, name));
  host.getSourceFile = (name, lang) => {
    const path = own(name);
    if (!contents.has(path) && VENDORED.test(path)) {
      // A dependency's file is parsed once per look's lifetime of the cache (the first look pays for it; #1143's budget).
      const hit = vendored.get(path);
      if (hit) return hit;
    }
    const text = host.readFile(name);
    if (text === undefined) return undefined;
    const sf = sourceFile(path, text, lang);
    if (!contents.has(path) && VENDORED.test(path)) vendored.set(path, sf);
    return sf;
  };
  return host;
}

/** Dependencies' parsed files, by path (see {@link VENDORED}); cleared with {@link parsed}. */
const vendored = new Map<string, ts.SourceFile>();

/** The last program per tsconfig, passed to the next as `oldProgram` so its structure and module resolution are reused. */
const lastProgram = new Map<string, ts.Program>();

interface TypeError {
  file: string;
  line?: number;
  code: number;
  message: string;
}

/** The errors TypeScript reports in the step's files in `program`. */
function errorsIn(program: ts.Program, root: string, files: readonly string[]): TypeError[] {
  const out: TypeError[] = [];
  for (const abs of files) {
    const sf = program.getSourceFile(abs);
    if (!sf) continue;
    const diags = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)];
    for (const d of diags) {
      if (d.category !== ts.DiagnosticCategory.Error) continue;
      const line = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : undefined;
      out.push({
        file: slash(relative(root, abs)),
        ...(line ? { line } : {}),
        code: d.code,
        message: ts.flattenDiagnosticMessageText(d.messageText, " "),
      });
    }
  }
  return out;
}

const keyOf = (e: TypeError) => `${e.file}\0${e.code}\0${e.message}`;

/** The errors in `after` that `before` did not have (as a multiset: two of the same where there was one is one new). */
export function newErrors<T extends TypeError>(before: readonly T[], after: readonly T[]): T[] {
  const left = new Map<string, number>();
  for (const e of before) left.set(keyOf(e), (left.get(keyOf(e)) ?? 0) + 1);
  return after.filter((e) => {
    const n = left.get(keyOf(e)) ?? 0;
    if (n > 0) {
      left.set(keyOf(e), n - 1);
      return false;
    }
    return true;
  });
}

const couldNot = (why: string): CheckFinding => ({
  kind: "critic",
  message: `Couldn't check types: ${why}`,
  by: TYPE_CHECK_NAME,
  blocking: false,
});

const tooSlow = (budgetMs: number) => couldNot(`it took over ${Math.round(budgetMs / 1000)} s.`);

/** What the type check reads of a step. */
export type TypeCheckInput = Pick<CheckInput, "root" | "files" | "before" | "after">;

/** The type check on one step: blocking findings for its new type errors; see the module comment. */
export function checkTypes(input: TypeCheckInput, options: TypeCheckOptions = {}): CheckFinding[] {
  const now = options.now ?? Date.now;
  const budget = options.budgetMs ?? TYPE_CHECK_BUDGET_MS;
  const t0 = now();
  const root = resolve(input.root);
  const abs = (f: string) => slash(isAbsolute(f) ? resolve(f) : resolve(root, f));
  const files = input.files.filter((f) => TS_FILE.test(f) && !DTS_FILE.test(f) && input.after[f] !== undefined);
  if (!files.length) return [];
  const project = projectFor(root, abs(files[0]!));
  if (!project) return [couldNot("no tsconfig.json covers the changed files.")];
  const options_: ts.CompilerOptions = { ...project.options, noEmit: true, skipLibCheck: true, incremental: false, composite: false };
  // Without it every file has errors, and the agent is sent back to fix what is not in the project.
  if (!options_.noLib && !existsSync(ts.getDefaultLibFilePath(options_))) return [couldNot("TypeScript's standard library is missing from Inspa.")];
  const rootNames = [...new Set([...project.fileNames.map((f) => slash(resolve(f))), ...files.map(abs)])];
  const targets = files.map(abs);
  const overBudget = () => now() - t0 > budget;

  const afterContents = new Map<string, string | undefined>();
  for (const f of input.files) afterContents.set(abs(f), input.after[f]);
  const old = lastProgram.get(project.config);
  const afterProgram = ts.createProgram({
    rootNames,
    options: options_,
    host: overlayHost(options_, afterContents),
    ...(old ? { oldProgram: old } : {}),
  });
  lastProgram.set(project.config, afterProgram);
  const after = errorsIn(afterProgram, root, targets);
  if (overBudget()) return [tooSlow(budget)];
  if (!after.length) return [];

  const beforeContents = new Map<string, string | undefined>();
  for (const f of input.files) beforeContents.set(abs(f), input.before[f]);
  const beforeRoots = rootNames.filter((f) => !beforeContents.has(f) || beforeContents.get(f) !== undefined);
  const beforeProgram = ts.createProgram({
    rootNames: beforeRoots,
    options: options_,
    host: overlayHost(options_, beforeContents),
    oldProgram: afterProgram,
  });
  const before = errorsIn(
    beforeProgram,
    root,
    targets.filter((f) => beforeContents.get(f) !== undefined),
  );
  if (overBudget()) return [tooSlow(budget)];
  const found = newErrors(before, after).sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
  return found.slice(0, MAX_TYPE_FINDINGS).map((e) => ({
    kind: "critic",
    message: oneLine(`Type error TS${e.code}: ${e.message}`),
    file: e.file,
    ...(e.line ? { line: e.line } : {}),
    by: TYPE_CHECK_NAME,
    blocking: true,
  }));
}

/** Checks `file` as it is, for what that leaves read: the next {@link checkTypes} of its project takes a fraction of the first. */
export function readTypes(root: string, file: string): void {
  try {
    const text = readFileSync(resolve(root, file), "utf8");
    checkTypes({ root, files: [file], before: { [file]: text }, after: { [file]: text } });
  } catch {
    // the file is gone: the step's own check says what is wrong
  }
}

// ── the type check's thread ──

type Answer = { id: number; findings?: CheckFinding[]; error?: string };
let thread: Worker | undefined;
let nextId = 0;
let idle: NodeJS.Timeout | undefined;
/**
 * How long the thread outlives its last use. It holds the types of the whole project (300 to 600 MB), so it is not kept
 * for a session nobody is editing; the next edit starts it again while the agent is still writing ({@link typeCheck}).
 */
export const TYPE_CHECK_IDLE_MS = 2 * 60_000;
const waiting = new Map<number, (answer: Omit<Answer, "id">) => void>();

/** Lets the thread, and the memory it holds, go once it has been idle. */
function stopWhenIdle(idleMs: number): void {
  clearTimeout(idle);
  idle = setTimeout(() => {
    if (waiting.size) return stopWhenIdle(idleMs);
    const w = thread;
    thread = undefined;
    void w?.terminate();
  }, idleMs);
  idle.unref();
}

/** The thread, started once and again after it is lost or let go; undefined where it can't run (the sources, in tests). */
function checkerThread(idleMs = TYPE_CHECK_IDLE_MS): Worker | undefined {
  stopWhenIdle(idleMs);
  if (thread) return thread;
  const file = fileURLToPath(new URL("./check-types-worker.js", import.meta.url));
  if (!existsSync(file)) return undefined;
  const w = new Worker(file);
  w.unref();
  w.on("message", ({ id, ...answer }: Answer) => waiting.get(id)?.(answer));
  const lost = () => {
    if (thread !== w) return;
    thread = undefined;
    for (const done of [...waiting.values()]) done({ error: "the type check stopped." });
  };
  w.on("error", lost);
  w.on("exit", lost);
  return (thread = w);
}

/** {@link checkTypes} off the main thread. An answer that comes after the budget is not waited for. */
async function checkTypesInThread(input: TypeCheckInput, options: TypeCheckOptions): Promise<CheckFinding[]> {
  const w = options.now ? undefined : checkerThread(options.idleMs);
  if (!w) return checkTypes(input, options);
  const { root, files, before, after } = input;
  const budgetMs = options.budgetMs ?? TYPE_CHECK_BUDGET_MS;
  const id = ++nextId;
  let timer: NodeJS.Timeout | undefined;
  const answer = await new Promise<Omit<Answer, "id">>((done) => {
    waiting.set(id, done);
    timer = setTimeout(() => done({ findings: [tooSlow(budgetMs)] }), budgetMs);
    w.postMessage({ id, input: { root, files, before, after }, budgetMs });
  });
  clearTimeout(timer);
  waiting.delete(id);
  stopWhenIdle(options.idleMs ?? TYPE_CHECK_IDLE_MS);
  return answer.findings ?? [couldNot(answer.error ?? "the type check stopped.")];
}

/**
 * The check-pass hook that type-checks a step (`runEdit` adds it with the critics). The same step looked at twice (the
 * look before it lands, then the one it lands with) is type-checked once: the last result is kept, keyed by the step's
 * TypeScript files and their contents.
 */
export function typeCheck({ first, ...options }: TypeCheckOptions & { first?: { root: string; file: string } } = {}): CheckCritic {
  let last: { key: string; findings: CheckFinding[] } | undefined;
  // Started now, on the file the agent is asked about, so the project's types are read by the time it has written something.
  if (!options.now) checkerThread(options.idleMs)?.postMessage({ first });
  return {
    name: TYPE_CHECK_NAME,
    async review(input) {
      const files = input.files.filter((f) => TS_FILE.test(f)).sort();
      const key = createHash("sha1")
        .update(JSON.stringify([resolve(input.root), files, files.map((f) => input.before[f] ?? null), files.map((f) => input.after[f] ?? null)]))
        .digest("hex");
      if (last?.key === key) return last.findings;
      const findings = await checkTypesInThread(input, options);
      last = { key, findings };
      return findings;
    },
  };
}
