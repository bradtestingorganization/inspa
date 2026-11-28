// Finds literals shaped like real credentials in the files under product/ (#1578).
//
// The repository's secret scanner fails a PR that adds one, real or fake, and a scanner that is red for fake
// values hides the day a real one is committed. Code that needs such a value (tests, dev scripts) builds it at run time from parts
// (`fakeSecret("stripe-live")` in the package's `test-secrets.ts`), so nothing credential-shaped is ever written down.
//
// Every pattern below is itself assembled from parts, so this file passes its own scan.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const TOKEN = "[A-Za-z0-9]";
const DASHES = "-".repeat(5);
const j = (...parts) => parts.join("");

/** `{ name, re }`: what counts as credential-shaped. A prefix only counts when key material follows it, so prose
 * such as "a test-mode key (sk_test_...)" and code such as `startsWith("sk_live_")` stay legal. */
export const PATTERNS = [
  { name: "Stripe API key", re: new RegExp(j("\\b(?:sk|rk|pk)", "_(?:live|test)_", TOKEN), "g") },
  { name: "Stripe webhook secret", re: new RegExp(j("\\bwh", "sec_", TOKEN), "g") },
  { name: "GitHub token", re: new RegExp(j("\\bgh", "[pousr]_", TOKEN), "g") },
  { name: "GitHub fine-grained token", re: new RegExp(j("\\bgithub", "_pat_", TOKEN), "g") },
  { name: "GitLab token", re: new RegExp(j("\\bgl", "pat-", "[A-Za-z0-9_-]{8,}"), "g") },
  { name: "Slack token", re: new RegExp(j("\\bxo", "x[abeoprs]-", TOKEN), "g") },
  { name: "Slack webhook URL", re: new RegExp(j("hooks\\.slack", "\\.com/services/", "T[A-Za-z0-9]+/B[A-Za-z0-9]+/", TOKEN, "{8,}"), "g") },
  { name: "AWS access key id", re: new RegExp(j("\\b(?:AK|AS)", "IA", "[0-9A-Z]{16}\\b"), "g") },
  { name: "Anthropic API key", re: new RegExp(j("\\bsk", "-ant-", TOKEN), "g") },
  { name: "OpenAI-style API key", re: new RegExp(j("\\bsk", "-(?:proj-)?", TOKEN, "{20,}"), "g") },
  { name: "Google API key", re: new RegExp(j("\\bAI", "za", "[0-9A-Za-z_-]{20,}"), "g") },
  { name: "npm token", re: new RegExp(j("\\bnp", "m_", TOKEN, "{20,}"), "g") },
  { name: "SendGrid key", re: new RegExp(j("\\bS", "G\\.", "[A-Za-z0-9_-]{16,}\\."), "g") },
  { name: "JSON web token", re: new RegExp(j("\\bey", "J[A-Za-z0-9_-]{8,}\\.", "ey", "J[A-Za-z0-9_-]{8,}\\."), "g") },
  { name: "bearer token", re: new RegExp(j("\\b[Bb]earer", "\\s+", "(?=[A-Za-z0-9._~+/=-]*[0-9])", "[A-Za-z0-9._~+/=-]{12,}"), "g") }, // a digit: not prose
  { name: "API key header", re: new RegExp(j("\\bx-api", "-key[\"']?\\s*[:=]\\s*[\"']?", TOKEN, "{8,}"), "gi") },
  // user:password@ in a URL. `$`, `{`, `}` (a value interpolated at run time) and `*` (the output of a redactor,
  // `***:***@`) never count as a written-down credential.
  { name: "credentials in a URL", re: new RegExp(j("\\b[a-z][a-z0-9+.-]*:", "//", "[^\\s/:@'\"`<>${}*]+", ":", "[^\\s/@'\"`<>${}*]+", "@"), "g") },
  { name: "token in a URL", re: new RegExp(j("\\b[a-z][a-z0-9+.-]*:", "//", "[A-Za-z0-9_-]{16,}", "@"), "g") },
  { name: "private key header", re: new RegExp(j(DASHES, "BEGIN ", "[A-Z0-9 ]*PRIVATE KEY", DASHES), "g") },
];

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", "test-results", "playwright-report"]);
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|icns|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|mp4|webm|mov|wasm|snap)$/i;

/** True for a file the guard reads: any text file. Tests and fixtures, and also source comments, scripts, docs and
 * `.env.example`, which hold the same shapes. `path` uses forward slashes. */
export function isScanned(path) {
  return !BINARY.test(path);
}

/** Every file under `root` the guard reads, as forward-slash paths relative to it. Not read: installed and built
 * output (SKIP_DIRS), files of 5 MB and more, and dot-directories, which hold generated state (e2e runs copy the
 * demo app into `examples/.e2e-*`, tools keep caches there). */
export function scannedFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") && e.isDirectory()) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(full);
        continue;
      }
      if (!e.isFile()) continue;
      const rel = relative(root, full).split(sep).join("/");
      if (isScanned(rel) && statSync(full).size < 5_000_000) out.push(rel);
    }
  };
  walk(root);
  return out.sort();
}

/** The credential-shaped literals in `text`: `{ file, line, name, match }`, one per hit, in reading order. */
export function scanText(file, text, patterns = PATTERNS) {
  const found = [];
  text.split("\n").forEach((content, i) => {
    for (const { name, re } of patterns) {
      for (const m of content.matchAll(re)) found.push({ file, line: i + 1, name, match: m[0], column: m.index + 1 });
    }
  });
  return found.sort((a, b) => a.line - b.line || a.column - b.column);
}

/** Problems with the allowlist itself. An entry is `{ file, match, reason }`: the file (relative to product/),
 * the exact text the scan reports there, and why that text has to be written down. */
export function allowlistProblems(allow) {
  const out = [];
  allow.forEach((e, i) => {
    const where = `allowlist entry ${i + 1}${e?.file ? ` (${e.file})` : ""}`;
    if (typeof e?.file !== "string" || !e.file) out.push(`${where}: needs "file"`);
    if (typeof e?.match !== "string" || !e.match) out.push(`${where}: needs "match"`);
    if (typeof e?.reason !== "string" || e.reason.trim().length < 20) out.push(`${where}: needs a "reason" (a sentence saying why this literal must stay)`);
  });
  return out;
}

/** Splits findings into the ones the allowlist covers and the rest, and names the entries that cover nothing. */
export function applyAllowlist(findings, allow) {
  const used = new Set();
  const rest = findings.filter((f) => {
    const i = allow.findIndex((e) => e.file === f.file && e.match === f.match);
    if (i < 0) return true;
    used.add(i);
    return false;
  });
  return { rest, unused: allow.filter((_, i) => !used.has(i)) };
}

/** Scans every file under `root` that the guard reads. */
export function scanTree(root) {
  return scannedFiles(root).flatMap((file) => scanText(file, readFileSync(join(root, file), "utf8")));
}

/** `file:line: what (the text)`, the line a failing guard prints. */
export const describeFinding = (f) => `${f.file}:${f.line}: ${f.name} (${f.match})`;
