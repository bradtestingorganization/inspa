/**
 * Component proposals (Ink's Scratch rule, competitor audit gap 3): Make component on a selection
 * no longer writes into `src`. It writes a **proposal**, a component that does not exist yet:
 *
 *   inspa/drafts/<kebab>/<Name>.tsx    the component, as the extraction would write it, plus a
 *                                      `proposalVariants` export (sample props per variant)
 *   inspa/drafts/<kebab>/<Name>.json   where it came from: the source file, the element's position
 *                                      and its exact markup, and where Promote will put it
 *
 * A proposal is a draft (#28, docs/drafts.md) in the committed design workspace: `StatCardDense` is
 * in `inspa/drafts/stat-card-dense/`. The app's source doesn't change and the app never imports it.
 * The Vite plugin renders a proposal's variants at `/__inspa/proposal/<Name>` (a sheet in Scratch on
 * the canvas); the session tracks it like any file (so steps, undo and diffs cover it) and the
 * handoff leaves every draft out.
 *
 * - {@link createProposal}: core's deterministic extraction (`rewriteExtractComponent`), with the
 *   component written to the proposal file (relative imports re-pointed) and the source untouched.
 * - {@link renameProposal}, {@link discardProposal}: scratch only.
 * - {@link promoteProposal}: the one way a proposal becomes code. It finds the element's markup in
 *   the source again (by its text, so edits elsewhere in the file don't matter), rewrites it to
 *   `<Name … />` with the import, writes `<components>/<Name>.tsx` from the proposal (without
 *   `proposalVariants`, imports re-pointed back), optionally does the same at other spots with the
 *   same markup ({@link proposalMatches}), and deletes the proposal.
 */
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { componentCatalog } from "./components.js";
import { resolveInsideRoot } from "./context.js";
import { assertInDesignerScope } from "./designer-scope.js";
import { buildFileDiff, type FileDiff } from "./edit/diff.js";
import { componentNameProblem, componentsFolder, rewriteExtractComponent } from "./edit/extract-component.js";
import { DESIGN_DIR, DRAFT_INTENT_FILE, DRAFTS_PATH, isDraftName, proposalDraftFiles, proposalDraftName } from "./design-workspace.js";
import { findJsxElement } from "./edit/text.js";
import { readIntent, writeIntent } from "./draft-intent.js";
import { recordDraftStage } from "./draft-record.js";
import { commitSource, readResolved, resolveSource } from "./source-resolve.js";

// A draft's intent record (#29), its recorder, its takes (#138), flow-level options' rejected
// takes (#232) and blank-draft layout (#217) are public through this drafts module until engine
// gives them their own lines in index.ts (the barrel is engine's seam).
export * from "./draft-intent.js";
export * from "./draft-record.js";
export * from "./draft-takes.js";
export * from "./draft-options.js";
export * from "./decisions.js";
export * from "./draft-layout.js";
// Open ×3 option sets (#1309, OP-3): the same arrangement.
export * from "./open-option-drafts.js";
// Proposed tokens (#137): the same arrangement, until engine adds `draft-tokens.ts` to index.ts.
export * from "./draft-tokens.js";

/** The hidden dev route the Vite plugin renders a proposal's sheet at: `/__inspa/proposal/<Name>`. */
export const PROPOSAL_ROUTE = "/__inspa/proposal";
/** The export of a proposal file that holds each variant's sample props. Promote drops it. */
export const PROPOSAL_VARIANTS_EXPORT = "proposalVariants";

const PROPOSAL_HEADER = "// Component proposal made with Inspa: a draft, not part of the app until it is promoted.";

export type ProposalRefusal = "invalid-name" | "exists" | "not-found" | "moved" | "unsafe" | "invalid";

/** A proposal can't be made, renamed, promoted or discarded; nothing was written. */
export class ProposalError extends Error {
  readonly reason: ProposalRefusal;
  constructor(reason: ProposalRefusal, message: string) {
    super(message);
    this.name = "ProposalError";
    this.reason = reason;
  }
}

/** The sidecar `inspa/drafts/<kebab>/<Name>.json`. */
export interface ProposalMeta {
  name: string;
  /** The source file the selection is in (root-relative, POSIX). */
  file: string;
  /** Where the element started when it was proposed (1-based). */
  line: number;
  column: number;
  /** The element's markup as it was, found again by Promote. */
  snippet: string;
  /** The element's tag, e.g. `td`. */
  tag: string;
  /** Where Promote writes the component (root-relative). */
  target: string;
  createdAt: string;
}

export interface ProposalInfo extends ProposalMeta {
  /** The proposal module (root-relative). */
  proposalFile: string;
  /** Its sheet: `/__inspa/proposal/<Name>`. */
  route: string;
  /** The element it came from, `file:line:col`, for the "proposed <Name>" outline on the screen. */
  from: string;
  /** Props the component takes, read from the proposal file. */
  props: string[];
  /** Its variants' names (`proposalVariants` keys), at least `Default` until someone removes it. */
  variants: string[];
  /** The first JSX element the component returns, `file:line:col`: what an agent edit of the proposal selects. */
  rootSrc?: string;
}

const PASCAL = /^[A-Z][A-Za-z0-9]{0,79}$/;
/** A PascalCase name that has a draft folder (`proposalDraftName`: its kebab case is at most 64 characters). */
export const isProposalName = (v: unknown): v is string => typeof v === "string" && PASCAL.test(v) && proposalDraftName(v) !== undefined;

/** The proposal module, `inspa/drafts/<kebab>/<Name>.tsx` (root-relative). Throws when `name` isn't a {@link isProposalName}. */
export const proposalFile = (name: string) => proposalDraftFiles(name).file;
const metaFile = (name: string) => proposalDraftFiles(name).meta;
export const proposalRoute = (name: string) => `${PROPOSAL_ROUTE}/${name}`;

/** A one-letter name is a draft's take (`A.tsx`, `B.tsx`, ...), so it can't name a proposal: `A` would be screen `a`'s first take. */
const TAKE_NAME = /^[A-Z]$/;

const kindOf = (file: string) => (/\.tsx$/i.test(file) ? ts.ScriptKind.TSX : /\.ts$/i.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JSX);
const parse = (file: string, code: string) => ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kindOf(file));

/**
 * Re-point the relative imports of a module written for `fromFile` so they resolve from `toFile`
 * (both root-relative). A relative specifier `keep` returns true for is left as written (a file
 * that moves together with the one it imports).
 */
export function repointImports(code: string, fromFile: string, toFile: string, keep?: (spec: string) => boolean): string {
  const fromDir = path.posix.dirname(fromFile);
  const toDir = path.posix.dirname(toFile);
  const re = (spec: string) => {
    if (!spec.startsWith("./") && !spec.startsWith("../")) return spec;
    if (keep?.(spec)) return spec;
    let rel = path.posix.relative(toDir, path.posix.join(fromDir, spec));
    if (!rel.startsWith(".")) rel = `./${rel}`;
    return rel;
  };
  return code
    .replace(/(\b(?:from|import)\s*)(["'])([^"'\n]+)\2/g, (_m, pre: string, q: string, spec: string) => `${pre}${q}${re(spec)}${q}`)
    .replace(/(\bimport\(\s*)(["'])([^"'\n]+)\2/g, (_m, pre: string, q: string, spec: string) => `${pre}${q}${re(spec)}${q}`);
}

/** The proposal module for an extracted component (its code as written for `target`). */
export function proposalSource(componentCode: string, target: string, name: string): string {
  const nl = componentCode.includes("\r\n") ? "\r\n" : "\n";
  const body = repointImports(componentCode, target, proposalFile(name)).replace(/\s+$/, "");
  return [
    PROPOSAL_HEADER,
    `// Promote writes it to ${target}; until then the app's source is unchanged.`,
    "",
    body,
    "",
    `/** Inspa: sample props for each variant on the proposal's sheet. Not part of the component: Promote drops it. */`,
    `export const ${PROPOSAL_VARIANTS_EXPORT}: Record<string, Record<string, unknown>> = {`,
    `  Default: {},`,
    `};`,
    "",
  ].join(nl);
}

/** The component file Promote writes from a proposal: no header, no `proposalVariants`, imports re-pointed to `target`. */
export function promotedSource(code: string, name: string, target: string): string {
  const sf = parse(proposalFile(name), code);
  let out = code;
  const st = sf.statements.find(
    (s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === PROPOSAL_VARIANTS_EXPORT),
  );
  if (st) out = out.slice(0, st.getFullStart()).replace(/\s+$/, "") + out.slice(st.getEnd());
  out = out.replace(/^\/\/ Component proposal made with Inspa[^\n]*\n(?:\/\/ Promote writes it to[^\n]*\n)?\r?\n?/, "");
  out = repointImports(out, proposalFile(name), target).replace(/\s+$/, "");
  return out + (code.includes("\r\n") ? "\r\n" : "\n");
}

/** What a proposal module says about itself: its props, its variants and its root element. */
export function readProposalModule(code: string, name: string): { props: string[]; variants: string[]; root?: { line: number; column: number } } {
  const sf = parse(proposalFile(name), code);
  let fn: ts.FunctionLikeDeclaration | undefined;
  const variants: string[] = [];
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name) fn = st;
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        if (d.name.text === name && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) fn = d.initializer;
        if (d.name.text === PROPOSAL_VARIANTS_EXPORT) {
          let init: ts.Expression = d.initializer;
          while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init) || ts.isParenthesizedExpression(init)) init = init.expression;
          if (ts.isObjectLiteralExpression(init)) {
            for (const p of init.properties) {
              if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) variants.push(p.name.text);
            }
          }
        }
      }
    }
  }
  const props: string[] = [];
  const param = fn?.parameters[0];
  if (param && ts.isObjectBindingPattern(param.name)) {
    for (const el of param.name.elements) {
      if (el.dotDotDotToken) continue;
      const key = el.propertyName ?? el.name;
      if (ts.isIdentifier(key) || ts.isStringLiteral(key)) props.push(key.text);
    }
  } else if (param) {
    // `(props: StatusCellProps)`: the interface's members, when it is in this file.
    const t = param.type && ts.isTypeReferenceNode(param.type) && ts.isIdentifier(param.type.typeName) ? param.type.typeName.text : null;
    const decl = t ? sf.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === t) : undefined;
    for (const m of decl?.members ?? []) if (m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) props.push(m.name.text);
  }
  let root: { line: number; column: number } | undefined;
  const find = (n: ts.Node): void => {
    if (root) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const lc = sf.getLineAndCharacterOfPosition(n.getStart(sf));
      root = { line: lc.line + 1, column: lc.character + 1 };
      return;
    }
    ts.forEachChild(n, find);
  };
  if (fn?.body) find(fn.body);
  return { props, variants, ...(root ? { root } : {}) };
}

function readMeta(root: string, name: string): ProposalMeta | null {
  try {
    const o = JSON.parse(readFileSync(path.join(root, metaFile(name)), "utf8")) as Partial<ProposalMeta>;
    if (o.name !== name || typeof o.file !== "string" || typeof o.snippet !== "string" || typeof o.target !== "string") return null;
    return {
      name,
      file: o.file,
      line: Number(o.line) || 1,
      column: Number(o.column) || 1,
      snippet: o.snippet,
      tag: typeof o.tag === "string" ? o.tag : "",
      target: o.target,
      createdAt: typeof o.createdAt === "string" ? o.createdAt : "",
    };
  } catch {
    return null;
  }
}

function info(root: string, meta: ProposalMeta): ProposalInfo | null {
  const file = proposalFile(meta.name);
  let code: string;
  try {
    code = readFileSync(path.join(root, file), "utf8");
  } catch {
    return null;
  }
  const mod = readProposalModule(code, meta.name);
  return {
    ...meta,
    proposalFile: file,
    route: proposalRoute(meta.name),
    from: `${meta.file}:${meta.line}:${meta.column}`,
    props: mod.props,
    variants: mod.variants,
    ...(mod.root ? { rootSrc: `${file}:${mod.root.line}:${mod.root.column}` } : {}),
  };
}

/** The draft folders in `root` (`inspa/drafts/<name>/`), each with its file names, sorted. */
function draftFolders(root: string): Array<{ folder: string; files: string[] }> {
  let dirs: string[];
  try {
    dirs = readdirSync(path.join(root, DRAFTS_PATH));
  } catch {
    return [];
  }
  return dirs
    .filter(isDraftName)
    .sort()
    .flatMap((folder) => {
      try {
        return [{ folder, files: readdirSync(path.join(root, DRAFTS_PATH, folder)) }];
      } catch {
        return []; // a file, not a folder
      }
    });
}

/** The proposal names with a `<Name><ext>` file in draft folder `folder`: `Name`'s own folder is `folder`, and it is never a take (`A.tsx`). */
const namesIn = (folder: string, files: readonly string[], ext: string) =>
  files.flatMap((f) => {
    if (!f.endsWith(ext)) return [];
    const name = f.slice(0, -ext.length);
    return isProposalName(name) && !TAKE_NAME.test(name) && proposalDraftName(name) === folder ? [name] : [];
  });

/** The proposals in `root` (a `<Name>.json` sidecar in its draft folder, `inspa/drafts/<kebab>/<Name>.json`), by name. */
export function listProposals(root: string): ProposalInfo[] {
  return draftFolders(root)
    .flatMap(({ folder, files }) => namesIn(folder, files, ".json"))
    .sort()
    .flatMap((name) => {
      const meta = readMeta(root, name);
      const i = meta && info(root, meta);
      return i ? [i] : [];
    });
}

export function getProposal(root: string, name: string): ProposalInfo | null {
  if (!isProposalName(name)) return null;
  const meta = readMeta(root, name);
  return meta && info(root, meta);
}

/** The app's component names. Drafts (proposals and screens in `inspa/drafts/`) are not the app's components. */
function takenNames(root: string): string[] {
  try {
    return componentCatalog(root)
      .filter((c) => !c.file.startsWith(`${DRAFTS_PATH}/`))
      .map((c) => c.name);
  } catch {
    return [];
  }
}

/**
 * The draft folders in `root` that hold a component proposal (#28, `proposalDraftName`:
 * `StatCardDense` → `stat-card-dense`), folder → proposal name. A folder is a proposal's when it has
 * the proposal's `<Name>.json` or `<Name>.tsx`, whether or not the proposal still reads back.
 */
export function proposalDraftFolders(root: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const { folder, files } of draftFolders(root)) {
    const name = [...new Set([...namesIn(folder, files, ".json"), ...namesIn(folder, files, ".tsx")])].sort()[0];
    if (name) out.set(folder, name);
  }
  return out;
}

/** Remove proposal `name`'s draft folder when nothing else (an intent.md, shots) is left in it. */
async function removeEmptyFolder(root: string, name: string): Promise<void> {
  await rmdir(path.join(root, proposalDraftFiles(name).dir)).catch(() => undefined);
}

/**
 * Throws {@link ProposalError} unless `name` is free for a new proposal. `except` is the proposal
 * being renamed: its own folder doesn't count as taken.
 *
 * The draft-folder rules (docs/drafts.md, #28): the name needs a draft folder, it is not one
 * letter (a take's file name, `A.tsx`), and its folder is not another proposal's (`HtmlBox` and
 * `HTMLBox`, which also collide on a case-insensitive disk) or another draft's (+ New screen
 * `status-cell` and `StatusCell`).
 */
function checkFreeName(root: string, name: string, except?: string): void {
  const problem = componentNameProblem(name);
  if (problem) throw new ProposalError("invalid-name", problem);
  const folder = proposalDraftName(name);
  if (!folder) {
    throw new ProposalError(
      "invalid-name",
      `${name} is too long. Pick a shorter name: its draft folder name (like stat-card-dense for StatCardDense) can be at most 64 characters.`,
    );
  }
  if (TAKE_NAME.test(name)) {
    throw new ProposalError("invalid-name", `${name} is one letter, and one-letter names are kept for a draft's takes (A.tsx, B.tsx). Pick a longer name.`);
  }
  if (existsSync(path.join(root, metaFile(name))) || existsSync(path.join(root, proposalFile(name)))) {
    throw new ProposalError("exists", `There is already a proposal named ${name}. Pick another name.`);
  }
  const sharer = proposalDraftFolders(root).get(folder);
  if (sharer && sharer !== except) {
    throw new ProposalError("exists", `${name} would share the draft folder ${folder} with the proposal ${sharer}. Pick another name.`);
  }
  if (!sharer && existsSync(path.join(root, DRAFTS_PATH, folder))) {
    throw new ProposalError("exists", `The draft ${folder} (a new screen or another draft) already uses the folder ${folder}. Pick another name.`);
  }
  if (takenNames(root).includes(name)) throw new ProposalError("exists", `A component named ${name} already exists. Pick another name.`);
}

/**
 * Propose the element at `src` as component `name`: writes `inspa/drafts/<kebab>/<name>.tsx` and
 * its sidecar. The source is read, never written. Throws {@link ProposalError} (nothing written).
 */
export async function createProposal(root: string, opts: { src: string; name: string }): Promise<ProposalInfo> {
  const name = opts.name.trim();
  checkFreeName(root, name);
  let loc;
  try {
    loc = resolveSource(root, opts.src);
  } catch (e) {
    throw new ProposalError("invalid", (e as Error).message);
  }
  const code = await readResolved(loc);
  const at = { line: loc.line, column: loc.column ?? 1 };
  const dir = componentsFolder(root, path.posix.dirname(loc.file));
  let out;
  try {
    out = rewriteExtractComponent(code, loc.file, at, name, { dir, taken: takenNames(root) });
  } catch (e) {
    const r = (e as { reason?: string }).reason;
    throw new ProposalError((r as ProposalRefusal) ?? "invalid", (e as Error).message);
  }
  if (existsSync(path.join(root, out.component.file))) throw new ProposalError("exists", `${out.component.file} already exists. Pick another name.`);
  const el = findJsxElement(parse(loc.file, code), at.line, at.column);
  if (!el) throw new ProposalError("not-found", `No JSX element starts at ${loc.file}:${at.line}:${at.column}.`);
  const meta: ProposalMeta = {
    name,
    file: loc.file,
    line: at.line,
    column: at.column,
    snippet: el.getText(),
    tag: out.tag,
    target: out.component.file,
    createdAt: new Date().toISOString(),
  };
  await mkdir(path.join(root, proposalDraftFiles(name).dir), { recursive: true });
  await writeFile(path.join(root, proposalFile(name)), proposalSource(out.component.code, out.component.file, name), { encoding: "utf8", flag: "wx" });
  await writeFile(path.join(root, metaFile(name)), JSON.stringify(meta, null, 2) + "\n", "utf8");
  return info(root, meta)!;
}

/** Remove a proposal. Nothing in the source changes. */
export async function discardProposal(root: string, name: string): Promise<ProposalMeta> {
  const meta = isProposalName(name) ? readMeta(root, name) : null;
  if (!meta) throw new ProposalError("not-found", `No proposal named ${name}.`);
  await unlink(path.join(root, proposalFile(name))).catch(() => undefined);
  await unlink(path.join(root, metaFile(name)));
  // A discarded draft takes its intent record with it (#564), so the folder is free again.
  await unlink(path.join(root, proposalDraftFiles(name).dir, DRAFT_INTENT_FILE)).catch(() => undefined);
  await removeEmptyFolder(root, name);
  return meta;
}

/** Rename a proposal: its files, the component (and its `<Name>Props`) inside, and where Promote writes it. */
export async function renameProposal(root: string, name: string, to: string): Promise<ProposalInfo> {
  const meta = isProposalName(name) ? readMeta(root, name) : null;
  if (!meta) throw new ProposalError("not-found", `No proposal named ${name}.`);
  const next = to.trim();
  if (next === name) return info(root, meta)!;
  checkFreeName(root, next, name);
  const target = `${path.posix.dirname(meta.target)}/${next}${path.posix.extname(meta.target) || ".tsx"}`;
  if (existsSync(path.join(root, target))) throw new ProposalError("exists", `${target} already exists. Pick another name.`);
  const code = readFileSync(path.join(root, proposalFile(name)), "utf8");
  const word = new RegExp(`(?<![\\w$])${name}(?=Props(?![\\w$])|(?![\\w$]))`, "g");
  const renamed = code.replace(word, next).replace(`Promote writes it to ${meta.target}`, `Promote writes it to ${target}`);
  const nextMeta: ProposalMeta = { ...meta, name: next, target };
  await mkdir(path.join(root, proposalDraftFiles(next).dir), { recursive: true });
  await writeFile(path.join(root, proposalFile(next)), renamed, { encoding: "utf8", flag: "wx" });
  await writeFile(path.join(root, metaFile(next)), JSON.stringify(nextMeta, null, 2) + "\n", "utf8");
  await unlink(path.join(root, proposalFile(name))).catch(() => undefined);
  await unlink(path.join(root, metaFile(name))).catch(() => undefined);
  if (proposalDraftName(next) !== proposalDraftName(name)) {
    moveIntent(root, proposalDraftName(name)!, proposalDraftName(next)!);
    await removeEmptyFolder(root, name);
  }
  return info(root, nextMeta)!;
}

/** A renamed proposal's intent record (#564) goes with it to its new folder. Never fails the rename. */
function moveIntent(root: string, from: string, to: string): void {
  try {
    const had = readIntent(root, from);
    if (!had) return;
    if (!readIntent(root, to)) writeIntent(root, to, { ...had, draft: to });
    unlinkSync(path.join(root, DRAFTS_PATH, from, DRAFT_INTENT_FILE));
  } catch (e) {
    console.warn(`inspa: could not move ${DRAFTS_PATH}/${from}/intent.md: ${(e as Error).message}`);
  }
}

/** The snippet as a regex that ignores how its whitespace is laid out (indentation changes when markup moves). */
function snippetPattern(snippet: string): RegExp {
  const parts = snippet
    .trim()
    .split(/\s+/)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(parts.join("\\s+"), "g");
}

/** Start offsets of the snippet's occurrences in `code`. */
function occurrences(code: string, snippet: string): number[] {
  const out: number[] = [];
  const re = snippetPattern(snippet);
  for (let m = re.exec(code); m; m = re.exec(code)) {
    out.push(m.index);
    re.lastIndex = m.index + Math.max(1, m[0].length);
  }
  return out;
}

const lineCol = (code: string, offset: number) => {
  const before = code.slice(0, offset);
  return { line: before.split("\n").length, column: offset - (before.lastIndexOf("\n") + 1) + 1 };
};
const offsetOf = (code: string, line: number, column: number) => {
  let off = 0;
  for (let i = 1; i < line; i++) {
    const nl = code.indexOf("\n", off);
    if (nl < 0) return code.length;
    off = nl + 1;
  }
  return off + column - 1;
};

/** The occurrence of the proposal's markup in its source file that it came from: the one nearest its old position. */
function originIndex(code: string, meta: ProposalMeta): number {
  const occ = occurrences(code, meta.snippet);
  if (!occ.length) return -1;
  const was = offsetOf(code, meta.line, meta.column);
  let best = 0;
  for (let i = 1; i < occ.length; i++) if (Math.abs(occ[i]! - was) < Math.abs(occ[best]! - was)) best = i;
  return best;
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".inspa", "dist", "build", ".next", "out", "coverage", ".turbo", ".vercel"]);

function sourceFiles(root: string, max = 3000): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    if (out.length >= max) return;
    let names: string[];
    try {
      names = readdirSync(path.join(root, rel));
    } catch {
      return;
    }
    for (const n of names.sort()) {
      if (out.length >= max) return;
      const r = rel ? `${rel}/${n}` : n;
      // The design workspace (`inspa/`, drafts included) is never the app's source. Only at the top: deeper down, an `inspa` folder is the app's own.
      if (SKIP_DIRS.has(n) || n.startsWith(".") || (!rel && n === DESIGN_DIR)) continue;
      let st;
      try {
        st = statSync(path.join(root, r));
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(r);
      else if (/\.[jt]sx$/.test(n) && !/\.(?:test|spec|stories)\./.test(n)) out.push(r);
    }
  };
  walk("");
  return out;
}

export interface ProposalSpot {
  /** `file:line:col` of the element. */
  src: string;
  file: string;
  line: number;
  column: number;
  /** The spot's first line, trimmed. */
  preview: string;
}

/** Other spots in the app with the same markup as the proposal's origin, which Promote can replace too. */
export function proposalMatches(root: string, name: string, max = 50): ProposalSpot[] {
  const meta = isProposalName(name) ? readMeta(root, name) : null;
  if (!meta) throw new ProposalError("not-found", `No proposal named ${name}.`);
  const out: ProposalSpot[] = [];
  for (const file of sourceFiles(root)) {
    let code: string;
    try {
      code = readFileSync(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    if (!code.includes(meta.snippet.trim().split(/\s+/)[0]!)) continue;
    const occ = occurrences(code, meta.snippet);
    const origin = file === meta.file ? originIndex(code, meta) : -1;
    occ.forEach((off, i) => {
      if (i === origin || out.length >= max) return;
      const { line, column } = lineCol(code, off);
      out.push({
        src: `${file}:${line}:${column}`,
        file,
        line,
        column,
        preview: code
          .slice(off, code.indexOf("\n", off) < 0 ? undefined : code.indexOf("\n", off))
          .trim()
          .slice(0, 120),
      });
    });
  }
  return out;
}

export interface PromoteProposalResult {
  name: string;
  /** The new component file. */
  componentFile: string;
  /** The source file the proposal came from, and where `<Name … />` now starts there. */
  file: string;
  src: string;
  /** Every app file written (the source files, then the component). */
  files: string[];
  /** How many spots now use the component (the origin plus the confirmed matches). */
  spots: number;
  tag: string;
  diffs: FileDiff[];
}

/**
 * Promote a proposal: the origin's markup (and each of `also`, spots from {@link proposalMatches})
 * becomes `<Name … />` with its import, the component is written at its target from the proposal,
 * and the proposal is deleted. Throws {@link ProposalError} with nothing written when the markup
 * can't be found any more (`moved`), the target exists, or the extraction is refused.
 */
export async function promoteProposal(root: string, name: string, opts: { also?: readonly string[] } = {}): Promise<PromoteProposalResult> {
  const meta = isProposalName(name) ? readMeta(root, name) : null;
  if (!meta) throw new ProposalError("not-found", `No proposal named ${name}.`);
  const proposalCode = readFileSync(path.join(root, proposalFile(name)), "utf8");
  const targetAbs = resolveInsideRoot(root, meta.target);
  if (existsSync(targetAbs)) throw new ProposalError("exists", `${meta.target} already exists. Rename the proposal first.`);
  if (takenNames(root).includes(name)) throw new ProposalError("exists", `A component named ${name} already exists. Rename the proposal first.`);

  // Every spot as (file, occurrence index), resolved against the text before anything changes.
  const before = new Map<string, string>();
  const read = (file: string) => {
    if (!before.has(file)) before.set(file, readFileSync(resolveInsideRoot(root, file), "utf8"));
    return before.get(file)!;
  };
  const spots = new Map<string, Set<number>>();
  const add = (file: string, i: number) => spots.set(file, (spots.get(file) ?? new Set()).add(i));
  let originCode: string;
  try {
    originCode = read(meta.file);
  } catch {
    throw new ProposalError(
      "moved",
      `${meta.file} is gone, so the <${meta.tag}> ${name} came from can't be replaced. Discard the proposal or propose it again.`,
    );
  }
  const origin = originIndex(originCode, meta);
  if (origin < 0)
    throw new ProposalError(
      "moved",
      `The <${meta.tag}> ${name} came from has changed in ${meta.file} since it was proposed, so it can't be replaced. Propose it again from the screen.`,
    );
  add(meta.file, origin);
  for (const s of opts.also ?? []) {
    const m = /^(.+):(\d+):(\d+)$/.exec(s);
    if (!m) throw new ProposalError("invalid", `"${s}" isn't a file:line:col spot.`);
    const file = m[1]!.replace(/\\/g, "/");
    let code: string;
    try {
      code = read(file);
    } catch {
      throw new ProposalError("not-found", `${file} isn't a file in this project.`);
    }
    const off = offsetOf(code, Number(m[2]), Number(m[3]));
    const i = occurrences(code, meta.snippet).indexOf(off);
    if (i < 0) throw new ProposalError("moved", `${s} doesn't have the proposal's markup any more. List the matches again.`);
    add(file, i);
  }

  const dir = path.posix.dirname(meta.target);
  const after = new Map<string, string>();
  let originSrc = "";
  let tag = meta.tag;
  for (const [file, set] of spots) {
    let code = before.get(file)!;
    // Last occurrence first: replacing one never changes the index of those before it.
    const order = [...set].sort((a, b) => b - a);
    let importLine: string | null = null;
    for (const i of order) {
      // The import a previous spot added would read as a name clash: take it out, the rewrite puts it back.
      if (importLine) code = code.replace(importLine, "");
      const off = occurrences(code, meta.snippet)[i];
      if (off === undefined) throw new ProposalError("moved", `The proposal's markup changed in ${file} while promoting.`);
      const lc = lineCol(code, off);
      let out;
      try {
        out = rewriteExtractComponent(code, file, lc, name, { dir });
      } catch (e) {
        const r = (e as { reason?: string }).reason;
        throw new ProposalError((r as ProposalRefusal) ?? "invalid", `${file}:${lc.line}:${lc.column}: ${(e as Error).message}`);
      }
      code = out.code;
      tag = out.tag;
      const im = new RegExp(`(?:\\r?\\n)?import \\{ ${name} \\} from ["'][^"'\\n]+["'];`).exec(code);
      importLine = im ? im[0] : null;
      if (file === meta.file && i === origin) originSrc = `${file}:${out.line}:${out.column}`;
    }
    after.set(file, code);
  }
  // Spots before the origin in its file moved it: find it again in the final text.
  {
    const code = after.get(meta.file)!;
    const call = new RegExp(`<${name}[\\s/>]`, "g");
    const calls: number[] = [];
    for (let m = call.exec(code); m; m = call.exec(code)) calls.push(m.index);
    const set = [...spots.get(meta.file)!].sort((a, b) => a - b);
    const k = set.indexOf(origin);
    if (calls[k] !== undefined) {
      const lc = lineCol(code, calls[k]!);
      originSrc = `${meta.file}:${lc.line}:${lc.column}`;
    }
  }

  const component = promotedSource(proposalCode, name, meta.target);
  const files = [...after.keys()];
  assertInDesignerScope(root, [...files.map((f) => resolveInsideRoot(root, f)), targetAbs]);
  await mkdir(path.dirname(targetAbs), { recursive: true });
  await writeFile(targetAbs, component, { encoding: "utf8", flag: "wx" });
  const written: string[] = [];
  try {
    for (const f of files) {
      const at = resolveSourceFile(root, f);
      if (at) commitSource(at, after.get(f)!);
      else await writeFile(resolveInsideRoot(root, f), after.get(f)!, "utf8");
      written.push(f);
    }
  } catch (e) {
    // Put back what was written: the promote is all or nothing.
    for (const f of written) await writeFile(resolveInsideRoot(root, f), before.get(f)!, "utf8").catch(() => undefined);
    await unlink(targetAbs).catch(() => undefined);
    throw e;
  }
  // The draft's intent record (#564) moves up to `proposal` and keeps the folder (the draft is marked,
  // not deleted). A draft with no record is left as it was; recording never fails the promote.
  const folder = proposalDraftName(name);
  if (folder) {
    try {
      if (readIntent(root, folder)) recordDraftStage(root, folder, "proposal");
    } catch (e) {
      console.warn(`inspa: could not update ${DRAFTS_PATH}/${folder}/intent.md: ${(e as Error).message}`);
    }
  }
  await unlink(path.join(root, proposalFile(name))).catch(() => undefined);
  await unlink(path.join(root, metaFile(name))).catch(() => undefined);
  await removeEmptyFolder(root, name);

  const tmp = await mkdtemp(path.join(tmpdir(), "inspa-promote-proposal-"));
  const diffs: FileDiff[] = [];
  try {
    for (const f of files) diffs.push(await buildFileDiff(tmp, f, Buffer.from(before.get(f)!), Buffer.from(after.get(f)!)));
    diffs.push(await buildFileDiff(tmp, meta.target, null, Buffer.from(component)));
  } catch {
    /* diffs are a nicety */
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    name,
    componentFile: meta.target,
    file: meta.file,
    src: originSrc,
    files: [...files, meta.target],
    spots: [...spots.values()].reduce((n, s) => n + s.size, 0),
    tag,
    diffs,
  };
}

/** A plain `file:1:1` location for `commitSource`, or null where the source resolver won't take one (runtime sessions). */
function resolveSourceFile(root: string, file: string) {
  try {
    return resolveSource(root, `${file}:1:1`);
  } catch {
    return null;
  }
}
