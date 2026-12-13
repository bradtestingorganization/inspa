// The no-churn checker for token writers (TK-fx, #1529; TK-fx2, #1691; master doc › PM-Specs-TK). TK-1 (#1505)
// reads, edits and writes tokens back in Tailwind v4 @theme, CSS custom properties and W3C token JSON, and TK-6/TK-7
// (#1694, #1695) in DTCG 2025.10 and Resolver Module files; writing must never churn the file. Two checks, each over
// the file's text:
// - roundTrip: a file read and written back with no edit is byte-identical.
// - editOnly: one token edit changes exactly one line, and on it only the value (the rest of the line, every other
//   line, the order and the names stay).
// A failure says what kind of churn it was: `reformat` (only whitespace or line breaks moved), `reorder` (the same
// lines in another order), `rename` (the declared names changed), or `changed` (anything else).
//
// CLI: `node e2e/token-churn.mjs [--writer <module>] [fixture ...]` round-trips every source file a fixture's
// tokens.golden.json lists through the writer module's default export, `(text, file) => string | Promise<string>`
// (no --writer: the identity writer, a self-check). Exits 1 on any churn.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const TOKEN_FIXTURES = ["tokens-tailwind4", "tokens-cssvars", "tokens-json", "tokens-dtcg2025", "tokens-resolver"];
export const FIXTURES_DIR = fileURLToPath(new URL("./fixtures/", import.meta.url));

/** The names a token file declares, in order: CSS custom properties (`--x:`) and JSON keys (`"x":`). */
export function declaredNames(text) {
  return [...text.matchAll(/(--[A-Za-z0-9_-]+)\s*:|"((?:[^"\\]|\\.)*)"\s*:/g)].map((m) => m[1] ?? m[2]);
}

/** The lines that differ, by index: [{ line (1-based), before, after }] (a missing line is null). */
export function lineDiff(before, after) {
  const a = before.split("\n");
  const b = after.split("\n");
  const out = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) out.push({ line: i + 1, before: a[i] ?? null, after: b[i] ?? null });
  }
  return out;
}

const sameMultiset = (x, y) => x.length === y.length && [...x].sort().join("\n") === [...y].sort().join("\n");

/** What kind of change turns `before` into `after`: same, reformat, rename, reorder or changed. */
export function classify(before, after) {
  if (before === after) return "same";
  if (before.replace(/\s+/g, "") === after.replace(/\s+/g, "")) return "reformat";
  const names = [declaredNames(before), declaredNames(after)];
  if (!sameMultiset(names[0], names[1])) return "rename";
  const lines = (t) =>
    t
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  if (sameMultiset(lines(before), lines(after))) return "reorder";
  return "changed";
}

/** `{ ok, kind, diff }` for a writer's output of an unedited file: ok only when byte-identical. */
export function checkRoundTrip(before, after) {
  const kind = classify(before, after);
  return { ok: kind === "same", kind, diff: lineDiff(before, after) };
}

/** Write `text` back through `writer` with no edit and check it (see checkRoundTrip). */
export async function roundTrip(text, writer, file = "") {
  return checkRoundTrip(text, await writer(text, file));
}

/**
 * `{ ok, kind, diff }` for one token edit: ok when exactly one line changed, `name` (when given) is on it, and the
 * only difference on it is the old value (`from`, when given) replaced by `to`, both as the source spells them
 * (`#000`, `"#000"`, …). ok results carry the replaced value as `from`.
 */
export function editOnly(before, after, { name, from, to }) {
  const diff = lineDiff(before, after);
  const fail = (kind) => ({ ok: false, kind, diff });
  if (diff.length !== 1 || diff[0].before === null || diff[0].after === null) {
    const kind = classify(before, after);
    return fail(kind === "same" ? "unchanged" : kind);
  }
  const { before: was, after: now } = diff[0];
  if (name && (!was.includes(name) || !now.includes(name))) return fail("rename");
  let p = 0;
  while (p < was.length && p < now.length && was[p] === now[p]) p++;
  let s = 0;
  while (s < was.length - p && s < now.length - p && was[was.length - 1 - s] === now[now.length - 1 - s]) s++;
  // `to` must cover the changed span [p, now.length - s); the old value is what it replaced.
  let spacing = false;
  for (let i = now.lastIndexOf(to, p); i >= 0; i = i === 0 ? -1 : now.lastIndexOf(to, i - 1)) {
    const tail = now.length - (i + to.length);
    if (tail > s) continue;
    const old = was.slice(i, was.length - tail);
    // Whitespace around the old value moved with it (`: #fff` -> `:#000`): that is reformatting.
    if (old && old !== old.trim() && (from === undefined || old.trim() === from)) spacing = true;
    if (!old || old !== old.trim() || /[;{}]/.test(old) || (from !== undefined && old !== from)) continue;
    return { ok: true, kind: "value", from: old, diff };
  }
  return fail(spacing ? "reformat" : "changed");
}

/** A fixture's golden file. */
export function readGolden(fixture) {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, fixture, "tokens.golden.json"), "utf8"));
}

const identity = (text) => text;

/** Round-trip every source file of each fixture through `writer`: [{ fixture, file, ok, kind, diff }]. */
export async function checkFixtures(writer = identity, fixtures = TOKEN_FIXTURES) {
  const out = [];
  for (const fixture of fixtures) {
    for (const file of readGolden(fixture).files) {
      const path = join(FIXTURES_DIR, fixture, file);
      out.push({ fixture, file, ...(await roundTrip(readFileSync(path, "utf8"), writer, path)) });
    }
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--writer");
  const writerPath = at >= 0 ? args.splice(at, 2)[1] : null;
  const writer = writerPath ? (await import(pathToFileURL(resolve(writerPath)).href)).default : identity;
  if (typeof writer !== "function") throw new Error(`${writerPath}: the default export is not a function`);
  const results = await checkFixtures(writer, args.length ? args : TOKEN_FIXTURES);
  for (const r of results) {
    console.log(`${r.ok ? "ok  " : "FAIL"} ${r.fixture}/${r.file}${r.ok ? "" : ` (${r.kind})`}`);
    for (const d of r.ok ? [] : r.diff.slice(0, 5)) console.log(`     ${d.line}: ${JSON.stringify(d.before)} -> ${JSON.stringify(d.after)}`);
  }
  if (results.some((r) => !r.ok)) process.exit(1);
}
