#!/usr/bin/env node
// Raw colours outside the token files fail lint (#127). Master doc › ARCH-Today › Styles: "Raw hex outside tokens
// fails lint."
//
// What counts: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` and `rgb()/rgba()/hsl()/hsla()` written with literal numbers,
//   - in `*.css` files (comments are skipped: they hold issue numbers such as `(#127)`), and
//   - in the string and template literals of `*.ts` / `*.tsx` files (where inline styles live). There an all-digit
//     3 or 4 character match (`"see #184"`) is an issue reference, not a colour, and does not count.
// Data, not style (a TS/TSX line only): a colour that is data and can never be a token, such as a palette table, says
// so in its own file with an `allow-raw-hex: <reason>` comment, on the same line or alone on the line above:
//     "slate-50": "#f8fafc", // allow-raw-hex: Tailwind palette data, not a style
// Where: `packages/` and `apps/`, except the token files (TOKEN_FILES), files generated from scanned sources
// (GENERATED_FILES), tests, fixtures, and built or installed output.
//
// The ratchet: `scripts/raw-hex.allow.json` holds today's offenders as `{ "file": count }`. Lint fails when a file
// has more raw colours than its count, when a file not in the list has any, and when a file has fewer than its
// count (so the list only ever goes down: run `node scripts/lint-raw-hex.mjs --update` to lower it, and commit it; any
// lane may commit a lowered list, docs/ownership.md).
// `--update` only lowers counts and drops files; it refuses while a file is over. `--update --force` writes the
// counts as they are (for the platform lane, e.g. when the token files move; say why on the PR).
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** The folders scanned, relative to the repo root. `examples/` is the user's side and is not scanned. */
export const ROOTS = ["packages", "apps"];

/** Where raw colours are allowed: the inspa token sheet. The tokens live in packages/ui/src/tokens.css until the kit
 * lane moves them to packages/kit/ (any `tokens*.css` there counts as a token file too). theme-force.css is generated
 * from tokens.css (packages/ui/scripts/theme-force.mjs), so a new token must not fail lint there. A file the kit lane
 * names as a token source goes here. */
export const TOKEN_FILES = ["packages/ui/src/tokens.css", "packages/ui/src/theme-force.css"];
const KIT_TOKEN_FILE = /^packages\/kit\/(?:.*\/)?tokens[^/]*\.css$/;

/** Checked-in files generated from other files, with their sources (#343). Their colours are copies of colours the
 * check already reads (or allows) in those sources, so they are not scanned: counting them again would make every new
 * token a generated file reads a lint failure. A file goes here only when each of its sources is a token file or a
 * scanned file, so a raw colour still fails lint where it is written. */
export const GENERATED_FILES = {
  // node packages/overlay/scripts/kit-css.mjs: the canvas kit plus the light values of the tokens it reads.
  "packages/overlay/src/kit-css.ts": ["packages/kit/canvas.css", "packages/kit/tokens.css"],
};

export const ALLOW_FILE = "scripts/raw-hex.allow.json";
const HINT = `use a token (var(--...)) from ${TOKEN_FILES[0]}; raw colours belong only in the token files (a colour in TS that is data, not a style, can carry an \`allow-raw-hex: <reason>\` comment)`;

const SKIP_DIRS = new Set([
  "node_modules", "dist", "build", "coverage", "target", "gen", "test-results", "playwright-report",
  "test", "tests", "__tests__", "__fixtures__", "fixtures", "__snapshots__", "e2e",
]);
const SKIP_FILE = /(?:\.test|\.spec|\.stories)\.[cm]?[jt]sx?$|\.d\.ts$/;

export const isTokenFile = (path) => TOKEN_FILES.includes(path) || KIT_TOKEN_FILE.test(path);

/** True for a file the check reads (`path` relative to the root, forward slashes). */
export function isScanned(path) {
  if (!/\.(?:css|tsx?)$/.test(path) || SKIP_FILE.test(path) || isTokenFile(path) || Object.hasOwn(GENERATED_FILES, path)) return false;
  const parts = path.split("/");
  if (!ROOTS.includes(parts[0])) return false;
  return !parts.slice(0, -1).some((d) => d.startsWith(".") || SKIP_DIRS.has(d));
}

/** Every file under `root` the check reads, sorted. */
export function scannedFiles(root) {
  const out = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && (e.name.startsWith(".") || SKIP_DIRS.has(e.name))) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        const rel = relative(root, full).split(sep).join("/");
        if (isScanned(rel)) out.push(rel);
      }
    }
  };
  for (const r of ROOTS) walk(join(root, r));
  return out.sort();
}

// `#` not after a word character, `&` (`&#123;`), `/` (a URL fragment) or `-`; 3, 4, 6 or 8 hex digits; then no more
// word characters. `url(#id)` is handled by the caller.
const HEX = /(?<![\w&/-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const FUNC = /\b(?:rgba?|hsla?)\(\s*[-+.\d]/g;

/** A line comment or block comment that excuses a line's colours as data: `allow-raw-hex: <reason>`. */
const ESCAPE = /(?:\/\/|\/\*).*\ballow-raw-hex:\s*\S/;
const ESCAPE_ONLY = /^\s*(?:\/\/|\/\*).*\ballow-raw-hex:\s*\S/;

/** The 1-based line numbers of a TS/TSX text whose colours an `allow-raw-hex:` comment excuses. */
export function escapedLines(text) {
  const lines = text.split("\n");
  const out = new Set();
  lines.forEach((l, i) => {
    if (!ESCAPE.test(l)) return;
    out.add(i + 1);
    if (ESCAPE_ONLY.test(l)) out.add(i + 2);
  });
  return out;
}

/** The raw colours in one stretch of text, as `{ index, match }` (index into `text`). */
function colours(text, { issueRefs }) {
  const out = [];
  for (const m of text.matchAll(HEX)) {
    if (issueRefs && /^#\d{3,4}$/.test(m[0])) continue;
    if (/url\(\s*["']?$/.test(text.slice(Math.max(0, m.index - 6), m.index))) continue;
    out.push({ index: m.index, match: m[0] });
  }
  for (const m of text.matchAll(FUNC)) out.push({ index: m.index, match: m[0].replace(/\s+/g, "") });
  return out;
}

/** `text` with every CSS comment blanked out (newlines kept, so line numbers stay right). */
export function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
}

/** The `[start, end)` ranges of `text` (a TS/TSX file) that are string or template literal text. */
function literalRanges(file, text) {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const out = [];
  const visit = (node) => {
    switch (node.kind) {
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      case ts.SyntaxKind.TemplateHead:
      case ts.SyntaxKind.TemplateMiddle:
      case ts.SyntaxKind.TemplateTail:
        out.push([node.getStart(sf), node.getEnd()]);
        return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** The raw colours in one file: `{ file, line, column, match }` in reading order. */
export function scanText(file, text) {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
  const at = (index) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: index - lineStarts[lo] + 1 };
  };
  const hits = [];
  if (file.endsWith(".css")) {
    for (const c of colours(stripCssComments(text), { issueRefs: false })) hits.push(c);
  } else {
    // Cheap pre-check: most files have nothing colour-shaped, and parsing them is the slow part.
    const cheap = new RegExp(`${HEX.source}|${FUNC.source}`);
    if (!cheap.test(text)) return [];
    for (const [start, end] of literalRanges(file, text)) {
      for (const c of colours(text.slice(start, end), { issueRefs: true })) hits.push({ index: start + c.index, match: c.match });
    }
  }
  const sorted = hits.sort((a, b) => a.index - b.index).map((h) => ({ file, ...at(h.index), match: h.match }));
  if (file.endsWith(".css")) return sorted;
  const escaped = escapedLines(text);
  return escaped.size ? sorted.filter((h) => !escaped.has(h.line)) : sorted;
}

/** Scans every file under `root` the check reads. */
export function scanTree(root) {
  return scannedFiles(root).flatMap((file) => scanText(file, readFileSync(join(root, file), "utf8")));
}

/** `{ file: count }` of the findings, sorted by file. */
export function countByFile(findings) {
  const out = {};
  for (const f of findings) out[f.file] = (out[f.file] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** Compares the findings with the allowlist. `over`: files with more than allowed (with their findings), `fresh`:
 * files not in the list (with their findings), `under`: files with fewer than allowed (the list must be lowered). */
export function compare(findings, allow) {
  const counts = countByFile(findings);
  const byFile = (file) => findings.filter((f) => f.file === file);
  const over = [];
  const fresh = [];
  const under = [];
  for (const [file, count] of Object.entries(counts)) {
    if (!(file in allow)) fresh.push({ file, count, findings: byFile(file) });
    else if (count > allow[file]) over.push({ file, count, allowed: allow[file], findings: byFile(file) });
  }
  for (const [file, allowed] of Object.entries(allow)) {
    const count = counts[file] ?? 0;
    if (count < allowed) under.push({ file, count, allowed });
  }
  return { counts, over, fresh, under, ok: !over.length && !fresh.length && !under.length };
}

const where = (f) => `${f.file}:${f.line}:${f.column}: raw colour ${f.match}`;

/** The lines a failing check prints. */
export function report({ over, fresh, under }) {
  const out = [];
  for (const { file, findings } of fresh) {
    out.push(`${file}: raw colours in a file that had none (${HINT}):`);
    for (const f of findings) out.push(`  ${where(f)}`);
  }
  for (const { file, count, allowed, findings } of over) {
    out.push(`${file}: ${count} raw colours, ${ALLOW_FILE} allows ${allowed} (${HINT}). The new one is among:`);
    for (const f of findings) out.push(`  ${where(f)}`);
  }
  for (const { file, count, allowed } of under) {
    out.push(`${file}: ${count} raw colours, ${ALLOW_FILE} still says ${allowed}: good, now lower it with \`node scripts/lint-raw-hex.mjs --update\` and commit the file (any lane may commit this, docs/ownership.md)`);
  }
  return out;
}

export function readAllow(root) {
  const path = join(root, ALLOW_FILE);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

export function writeAllow(root, counts) {
  writeFileSync(join(root, ALLOW_FILE), `${JSON.stringify(counts, null, 2)}\n`);
}

/** The CLI. Returns the exit code. */
export function main(argv, { root, log = console.log, error = console.error } = {}) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  root ??= arg("--root") ?? join(dirname(fileURLToPath(import.meta.url)), "..");
  const result = compare(scanTree(root), readAllow(root));
  const total = Object.values(result.counts).reduce((a, b) => a + b, 0);
  if (argv.includes("--update")) {
    if ((result.over.length || result.fresh.length) && !argv.includes("--force")) {
      for (const line of report({ ...result, under: [] })) error(line);
      error(`raw-hex: not updating ${ALLOW_FILE}: --update only lowers counts. Use a token instead.`);
      return 1;
    }
    writeAllow(root, result.counts);
    log(`raw-hex: wrote ${ALLOW_FILE} (${total} raw colours in ${Object.keys(result.counts).length} files)`);
    return 0;
  }
  if (!result.ok) {
    for (const line of report(result)) error(line);
    return 1;
  }
  log(`raw-hex: ${total} raw colours in ${Object.keys(result.counts).length} files, none over ${ALLOW_FILE}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
