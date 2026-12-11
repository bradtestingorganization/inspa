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
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { CheckFinding } from "@inspa/protocol";
import ts from "typescript";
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
}

const slash = (p: string) => p.replace(/\\/g, "/");

/** One line, at most {@link MAX_LINE} characters. */
function oneLine(text: string): string {
  const t = text.replace(/\s*[\r\n]+\s*/g, " ").trim() || "Type error";
  return t.length > MAX_LINE ? `${t.slice(0, MAX_LINE - 1).trimEnd()}…` : t;
}

interface Project {
  options: ts.CompilerOptions;
  fileNames: string[];
  refs?: readonly ts.ProjectReference[];
}

/** The parsed tsconfig at `path`, or undefined when it can't be read. */
function parseConfig(path: string): Project | undefined {
  const read = ts.readConfigFile(path, ts.sys.readFile);
  if (read.error) return undefined;
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(path), undefined, path);
  return { options: parsed.options, fileNames: parsed.fileNames, ...(parsed.projectReferences ? { refs: parsed.projectReferences } : {}) };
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
      if (p) return { options: p.options, fileNames: [...p.fileNames, file] };
    }
    if (dir === top || dirname(dir) === dir) return undefined;
    dir = dirname(dir);
  }
}

/** A host that reads the step's files from `contents` (missing there: the file does not exist), the rest from disk. */
function overlayHost(options: ts.CompilerOptions, contents: ReadonlyMap<string, string | undefined>): ts.CompilerHost {
  const host = ts.createCompilerHost(options, true);
  const own = (name: string) => slash(resolve(name));
  const { readFile, fileExists, getSourceFile } = host;
  host.readFile = (name) => (contents.has(own(name)) ? contents.get(own(name)) : readFile.call(host, name));
  host.fileExists = (name) => (contents.has(own(name)) ? contents.get(own(name)) !== undefined : fileExists.call(host, name));
  host.getSourceFile = (name, lang, onError, create) => {
    if (!contents.has(own(name))) return getSourceFile.call(host, name, lang, onError, create);
    const text = contents.get(own(name));
    return text === undefined ? undefined : ts.createSourceFile(name, text, lang, true);
  };
  return host;
}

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

/** The type check on one step: blocking findings for its new type errors; see the module comment. */
export function checkTypes(input: Pick<CheckInput, "root" | "files" | "before" | "after">, options: TypeCheckOptions = {}): CheckFinding[] {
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
  const rootNames = [...new Set([...project.fileNames.map((f) => slash(resolve(f))), ...files.map(abs)])];
  const targets = files.map(abs);
  const overBudget = () => now() - t0 > budget;
  const tooSlow = () => couldNot(`it took over ${Math.round(budget / 1000)} s.`);

  const afterContents = new Map<string, string | undefined>();
  for (const f of input.files) afterContents.set(abs(f), input.after[f]);
  const afterProgram = ts.createProgram({ rootNames, options: options_, host: overlayHost(options_, afterContents) });
  const after = errorsIn(afterProgram, root, targets);
  if (overBudget()) return [tooSlow()];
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
  const before = errorsIn(beforeProgram, root, targets.filter((f) => beforeContents.get(f) !== undefined));
  if (overBudget()) return [tooSlow()];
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

/** The check-pass hook that type-checks a step (`runEdit` adds it with the critics). */
export function typeCheck(options: TypeCheckOptions = {}): CheckCritic {
  return {
    name: TYPE_CHECK_NAME,
    async review(input) {
      return checkTypes(input, options);
    },
  };
}
