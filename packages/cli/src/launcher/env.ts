// Env file helper for the desktop app (#1477). A designer opens a teammate's repo that
// needs a `.env` they do not have: this says which keys the project asks for, which are
// missing, and writes values the designer pastes or imports from a file an engineer sent.
//
// Rules this file keeps:
// - A value from a real env file never leaves this module: results carry key names and
//   whether each is set, nothing else. Nothing here logs.
// - Writes go to one file directly inside the project folder (`.env.local` by default),
//   never through a symlink, with user-only permissions (0600), atomically.
// - An existing value is kept unless the caller passes `overwrite: true`.
// - In a git repo the target must be untracked and ignored, or the write is refused with
//   the ignore line to add.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Example files that name the keys a project needs, in the order they are read. */
export const ENV_EXAMPLE_FILES = [
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.local.example',
  '.env.local.sample',
  '.env.local.template',
  '.env.development.example',
  '.env.dist',
  'env.example',
  'example.env',
] as const;

/** Real env files a dev server loads (Vite and Next.js conventions). Later files win. */
export const ENV_REAL_FILES = ['.env', '.env.development', '.env.local', '.env.development.local'] as const;

/** The file `writeEnv` writes unless told otherwise. */
export const ENV_TARGET = '.env.local';

const MAX_BYTES = 1024 * 1024;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TARGET_RE = /^\.env(\.[A-Za-z0-9_-]+)*$/;
const NOT_A_TARGET_RE = /(^|\.)(example|sample|template|dist|defaults)(\.|$)/i;

export interface EnvEntry {
  key: string;
  value: string;
  /** Comment lines directly above the key plus the comment after the value. */
  comment: string | null;
  /** The line was written as `export KEY=...`. */
  exported: boolean;
  /** Zero-based first and last line of the entry (a quoted value can span lines). */
  startLine: number;
  endLine: number;
  /** The comment after the value, as written (with its `#`). */
  inlineComment: string | null;
}

export interface ParsedEnv {
  /** Every assignment in file order, duplicates included. */
  entries: EnvEntry[];
  /** Key to value. A key given twice keeps its last value, as dotenv does. */
  values: Record<string, string>;
  /** Keys that appear more than once. */
  duplicates: string[];
}

// The grammar dotenv reads: `KEY=value`, `export KEY=value`, `KEY: value`; single, double
// or backtick quotes (a quoted value may span lines); `#` starts a comment outside quotes.
// Unlike dotenv, whitespace here never crosses a line end.
const LINE_RE =
  /^[ \t]*(export[ \t]+)?([\w.-]+)(?:[ \t]*=[ \t]*|:[ \t]+)('(?:\\'|[^'])*'|"(?:\\"|[^"])*"|`(?:\\`|[^`])*`|[^#\n]+)?[ \t]*(#.*)?$/gm;

function normalise(text: string): string {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, '\n');
}

function commentText(line: string): string {
  return line.replace(/^[ \t]*#+[ \t]?/, '').trim();
}

/** Parse the text of an env file. Never throws. */
export function parseEnv(text: string): ParsedEnv {
  const src = normalise(text);
  const lines = src.split('\n');
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }
  const lineAt = (index: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((lineStarts[mid] ?? 0) <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const entries: EnvEntry[] = [];
  const values: Record<string, string> = Object.create(null) as Record<string, string>;
  const duplicates = new Set<string>();
  for (const m of src.matchAll(LINE_RE)) {
    const key = m[2] ?? '';
    let value = (m[3] ?? '').trim();
    const quoted = /^(['"`])([\s\S]*)\1$/.exec(value);
    if (quoted) {
      value = quoted[2] ?? '';
      if (quoted[1] === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r');
    }
    const startLine = lineAt(m.index);
    const endLine = lineAt(m.index + m[0].length);

    const above: string[] = [];
    for (let i = startLine - 1; i >= 0 && /^[ \t]*#/.test(lines[i] ?? ''); i--) {
      const c = commentText(lines[i] ?? '');
      // Skip rulers (`# -----`) and commented-out assignments (`# KEY=value`).
      if (/[A-Za-z0-9]/.test(c) && !/^[\w.-]+[ \t]*=/.test(c)) above.unshift(c);
    }
    const inlineComment = m[4] ?? null;
    if (inlineComment && commentText(inlineComment)) above.push(commentText(inlineComment));

    if (key in values) duplicates.add(key);
    values[key] = value;
    entries.push({
      key,
      value,
      comment: above.length ? above.join('\n') : null,
      exported: Boolean(m[1]),
      startLine,
      endLine,
      inlineComment,
    });
  }
  return { entries, values, duplicates: [...duplicates] };
}

/**
 * How a value is written so dotenv reads the same value back: bare when it can be, else
 * quoted. Returns null for the rare value no quoting can carry (the caller reports the key).
 */
export function formatEnvValue(value: string): string | null {
  if (value === '') return '';
  if (value.includes('\0')) return null;
  if (/^[^\s#'"`]+$/.test(value)) return value;
  // A backslash before the closing quote would be read as an escaped quote.
  if (value.endsWith('\\')) return null;
  const hasNewline = /[\r\n]/.test(value);
  const hasEscape = /\\[nr]/.test(value); // double quotes would turn these into line breaks
  if (!hasNewline) {
    if (!value.includes("'")) return `'${value}'`;
    if (!value.includes('"') && !hasEscape) return `"${value}"`;
    if (!value.includes('`')) return `\`${value}\``;
    return null;
  }
  if (!value.includes('"') && !hasEscape) {
    return `"${value.replace(/\r/g, '\\r').replace(/\n/g, '\\n')}"`;
  }
  if (value.includes('\r')) return null;
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('`')) return `\`${value}\``;
  return null;
}

// ---------------------------------------------------------------------------------------
// Reading

function projectRoot(dir: string): string | null {
  try {
    const root = fs.realpathSync(dir);
    return fs.statSync(root).isDirectory() ? root : null;
  } catch {
    return null;
  }
}

function isInside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Read a file by name from the project folder. A link that leaves the folder is not read. */
function readProjectFile(root: string, name: string): string | null {
  try {
    const real = fs.realpathSync(path.join(root, name));
    if (!isInside(root, real)) return null;
    const stat = fs.statSync(real);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    return fs.readFileSync(real, 'utf8');
  } catch {
    return null;
  }
}

export interface EnvKeyStatus {
  key: string;
  /** The comment the example file gives the key, if any. */
  comment: string | null;
  /** The example file gives the key a value. */
  hasDefault: boolean;
  /** A real env file gives the key a value (not an empty one). */
  set: boolean;
  /** The real env file that sets it, e.g. `.env.local`. */
  setIn: string | null;
  /** The example file that names it. */
  from: string;
}

export interface EnvStatus {
  /** `unknown`: no example file, so nothing says what the project needs. */
  status: 'unknown' | 'missing' | 'ready';
  exampleFiles: string[];
  keys: EnvKeyStatus[];
  /** Keys the example names that no real env file sets. */
  missing: string[];
  /** The real env files found. */
  envFiles: string[];
}

interface Example {
  files: string[];
  keys: { key: string; comment: string | null; from: string }[];
  defaults: Record<string, string>;
}

/** An example value that only shows where the real one goes: `your-api-key`, `<token>`, `sk_test_***`, `changeme`. */
const PLACEHOLDER_RE = /\*{2,}|\.{3}|x{4,}|^<.*>$|^\[.*\]$|\b(?:your|change|replace|insert|enter|add)[-_ ]?(?:me|this|here|[-_ ]\w+)\b|\bplaceholder\b|\btodo\b/i;

function readExample(root: string): Example {
  const files: string[] = [];
  const keys = new Map<string, { key: string; comment: string | null; from: string }>();
  const defaults: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const name of ENV_EXAMPLE_FILES) {
    const text = readProjectFile(root, name);
    if (text === null) continue;
    files.push(name);
    for (const entry of parseEnv(text).entries) {
      const seen = keys.get(entry.key);
      if (!seen) keys.set(entry.key, { key: entry.key, comment: entry.comment, from: name });
      else if (!seen.comment && entry.comment) seen.comment = entry.comment;
      if (entry.value !== '' && !PLACEHOLDER_RE.test(entry.value) && !(entry.key in defaults)) defaults[entry.key] = entry.value;
    }
  }
  return { files, keys: [...keys.values()], defaults };
}

/** Key to the real env file that gives it a value. Values are dropped here. */
function readSetKeys(root: string): { setIn: Map<string, string>; files: string[] } {
  const setIn = new Map<string, string>();
  const files: string[] = [];
  for (const name of ENV_REAL_FILES) {
    const text = readProjectFile(root, name);
    if (text === null) continue;
    files.push(name);
    const { values } = parseEnv(text);
    for (const key of Object.keys(values)) {
      if (values[key] !== '') setIn.set(key, name);
    }
  }
  return { setIn, files };
}

/**
 * Which keys the project needs and which are missing. Reads the example files for the key
 * names and the real env files only to see which keys they set: no value from a real env
 * file is in the result.
 */
export function envStatus(dir: string): EnvStatus {
  const root = projectRoot(dir);
  if (!root) return { status: 'unknown', exampleFiles: [], keys: [], missing: [], envFiles: [] };
  const example = readExample(root);
  const { setIn, files } = readSetKeys(root);
  if (example.files.length === 0) {
    return { status: 'unknown', exampleFiles: [], keys: [], missing: [], envFiles: files };
  }
  const keys: EnvKeyStatus[] = example.keys.map((k) => ({
    key: k.key,
    comment: k.comment,
    hasDefault: k.key in example.defaults,
    set: setIn.has(k.key),
    setIn: setIn.get(k.key) ?? null,
    from: k.from,
  }));
  const missing = keys.filter((k) => !k.set).map((k) => k.key);
  return {
    status: missing.length ? 'missing' : 'ready',
    exampleFiles: example.files,
    keys,
    missing,
    envFiles: files,
  };
}

// ---------------------------------------------------------------------------------------
// Writing

export type EnvRefusalReason =
  | 'not-a-folder'
  | 'bad-target'
  | 'symlink'
  | 'tracked'
  | 'not-ignored'
  | 'git-unavailable'
  | 'too-large'
  | 'io';

export interface EnvRefusal {
  ok: false;
  reason: EnvRefusalReason;
  /** A plain sentence for the person. Never contains a value. */
  message: string;
  /** With `not-ignored`: the line to add to `.gitignore`. */
  ignoreLine?: string;
}

export interface EnvWriteOptions {
  /** Replace values the file already has. Off by default. */
  overwrite?: boolean;
  /** Also write the example file's default for every key no env file sets. */
  defaults?: boolean;
  /** A file name directly in the project folder, e.g. `.env`. Default `.env.local`. */
  file?: string;
}

export type EnvWriteResult =
  | {
      ok: true;
      file: string;
      /** Keys written. */
      written: string[];
      /** Keys left alone because the file already has a value for them. */
      skipped: string[];
      /** Keys not written: not a valid name, or a value no env file can hold. */
      rejected: string[];
    }
  | EnvRefusal;

function refuse(reason: EnvRefusalReason, message: string, ignoreLine?: string): EnvRefusal {
  return ignoreLine ? { ok: false, reason, message, ignoreLine } : { ok: false, reason, message };
}

function git(root: string, args: string[]): number | null {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[name];
  try {
    execFileSync('git', ['-C', root, ...args], { env, stdio: 'ignore', timeout: 10_000 });
    return 0;
  } catch (err) {
    const status = (err as { status?: unknown }).status;
    return typeof status === 'number' ? status : null;
  }
}

function hasGitFolderAbove(root: string): boolean {
  for (let dir = root; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

/** Null when the file is safe from a commit (ignored, or the folder is not a git repo). */
function gitRefusal(root: string, file: string): EnvRefusal | null {
  if (git(root, ['rev-parse', '--is-inside-work-tree']) !== 0) {
    if (!hasGitFolderAbove(root)) return null;
    return refuse(
      'git-unavailable',
      `Could not ask git whether ${file} is ignored, so nothing was written.`,
    );
  }
  if (git(root, ['ls-files', '--error-unmatch', '--', file]) === 0) {
    return refuse(
      'tracked',
      `${file} is tracked by git, so anything written to it would be committed and shared. ` +
        `Nothing was written. Ask an engineer to stop tracking it first.`,
    );
  }
  const ignored = git(root, ['check-ignore', '-q', '--', file]);
  if (ignored === 0) return null;
  if (ignored === 1) {
    return refuse(
      'not-ignored',
      `${file} is not ignored by git, so it could be committed and shared by mistake. ` +
        `Nothing was written. Add this line to .gitignore first: ${file}`,
      file,
    );
  }
  return refuse('git-unavailable', `Could not ask git whether ${file} is ignored, so nothing was written.`);
}

/**
 * Write values to `.env.local`. Keeps every existing line and comment, fills a key that is
 * there in place, appends the rest. A key that already has a value is skipped unless
 * `overwrite` is set. Refuses (and writes nothing) when the file is a symlink, would land
 * outside the project folder, is tracked by git, or is not ignored.
 */
export function writeEnv(
  dir: string,
  values: Record<string, string>,
  options: EnvWriteOptions = {},
): EnvWriteResult {
  const root = projectRoot(dir);
  if (!root) return refuse('not-a-folder', 'The project folder could not be opened.');

  const file = options.file ?? ENV_TARGET;
  const target = typeof file === 'string' ? path.join(root, file) : '';
  if (
    typeof file !== 'string' ||
    !TARGET_RE.test(file) ||
    NOT_A_TARGET_RE.test(file) ||
    path.dirname(target) !== root
  ) {
    return refuse(
      'bad-target',
      'Values can only be written to an env file directly inside the project folder, such as .env.local.',
    );
  }

  let existing = '';
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) {
      return refuse('symlink', `${file} is a link to another file, so nothing was written.`);
    }
    if (!stat.isFile()) return refuse('bad-target', `${file} is not a file, so nothing was written.`);
    if (stat.size > MAX_BYTES) return refuse('too-large', `${file} is too large to edit here.`);
    existing = fs.readFileSync(target, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      return refuse('io', `${file} could not be read (${String((err as NodeJS.ErrnoException).code)}).`);
    }
  }

  const refusal = gitRefusal(root, file);
  if (refusal) return refusal;

  const wanted = new Map<string, string>();
  if (options.defaults) {
    const example = readExample(root);
    const { setIn } = readSetKeys(root);
    for (const [key, value] of Object.entries(example.defaults)) {
      if (!setIn.has(key)) wanted.set(key, value);
    }
  }
  for (const [key, value] of Object.entries(values)) wanted.set(key, value);

  const eol = /\r\n/.test(existing) ? '\r\n' : '\n';
  const lines = existing === '' ? [] : normalise(existing).split('\n');
  const hadFinalNewline = lines.length > 0 && lines[lines.length - 1] === '';
  if (hadFinalNewline) lines.pop();

  const last = new Map<string, EnvEntry>();
  for (const entry of parseEnv(existing).entries) last.set(entry.key, entry);

  const written: string[] = [];
  const skipped: string[] = [];
  const rejected: string[] = [];
  const replace: { entry: EnvEntry; line: string }[] = [];
  const append: string[] = [];
  for (const [key, value] of wanted) {
    const formatted = KEY_RE.test(key) && typeof value === 'string' ? formatEnvValue(value) : null;
    if (formatted === null) {
      rejected.push(key);
      continue;
    }
    const entry = last.get(key);
    if (entry && entry.value !== '' && !options.overwrite) {
      skipped.push(key);
      continue;
    }
    if (entry) {
      const tail = entry.inlineComment ? ` ${entry.inlineComment}` : '';
      replace.push({ entry, line: `${entry.exported ? 'export ' : ''}${key}=${formatted}${tail}` });
    } else {
      append.push(`${key}=${formatted}`);
    }
    written.push(key);
  }
  if (written.length === 0) return { ok: true, file, written, skipped, rejected };

  replace.sort((a, b) => b.entry.startLine - a.entry.startLine);
  for (const { entry, line } of replace) {
    lines.splice(entry.startLine, entry.endLine - entry.startLine + 1, ...line.split('\n'));
  }
  lines.push(...append.flatMap((line) => line.split('\n')));
  const text = lines.join(eol) + eol;

  // Atomic: a new 0600 file next to the target (created exclusively, so never through a
  // link), then a rename over it. A rename replaces a link instead of following it.
  const temp = path.join(root, `.env.inspa-${crypto.randomBytes(8).toString('hex')}.tmp`);
  try {
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, text);
      fs.fchmodSync(fd, 0o600);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    return refuse('io', `${file} could not be written (${String((err as NodeJS.ErrnoException).code)}).`);
  }
  return { ok: true, file, written, skipped, rejected };
}

export interface EnvImportOptions {
  /** Replace values the file already has. Off by default. */
  overwrite?: boolean;
  /** Keys the example does not name that the person confirmed they want anyway. */
  include?: string[];
  /** As in `writeEnv`. */
  file?: string;
}

export type EnvImportResult =
  | {
      ok: true;
      file: string;
      /** Keys written. */
      set: string[];
      /** Keys left alone because the file already has a value for them. */
      skipped: string[];
      /** Keys in the text the example does not name: not written, listed for confirmation. */
      unknown: string[];
      /** Keys in the text with no value. */
      empty: string[];
      /** Keys that could not be written. */
      rejected: string[];
    }
  | EnvRefusal;

/**
 * Take the text of an env file an engineer sent (pasted or dropped). Keys the example
 * names are written; any other key is only listed in `unknown`, and written on a second
 * call that names it in `include`. Reports key names, never values.
 */
export function importEnv(dir: string, text: string, options: EnvImportOptions = {}): EnvImportResult {
  const root = projectRoot(dir);
  if (!root) return refuse('not-a-folder', 'The project folder could not be opened.');
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) {
    return refuse('too-large', 'That is too large to be an env file.');
  }
  const known = new Set(readExample(root).keys.map((k) => k.key));
  for (const key of options.include ?? []) known.add(key);

  const parsed = parseEnv(text);
  const values: Record<string, string> = {};
  const unknown: string[] = [];
  const empty: string[] = [];
  for (const [key, value] of Object.entries(parsed.values)) {
    if (!known.has(key)) unknown.push(key);
    else if (value === '') empty.push(key);
    else values[key] = value;
  }
  const file = options.file ?? ENV_TARGET;
  if (Object.keys(values).length === 0) {
    return { ok: true, file, set: [], skipped: [], unknown, empty, rejected: [] };
  }
  const result = writeEnv(root, values, { overwrite: options.overwrite, file });
  if (!result.ok) return result;
  return {
    ok: true,
    file: result.file,
    set: result.written,
    skipped: result.skipped,
    unknown,
    empty,
    rejected: result.rejected,
  };
}
