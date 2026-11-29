/**
 * The publish scan for a share-link snapshot (#445, master doc › Canvas screens › E15 › FR-17 "No secrets"): before a
 * snapshot leaves the machine, every file in it is searched for
 * - anything shaped like a credential (the same shapes the repository's own guard refuses,
 *   `scripts/credential-literals.mjs`, mirrored here because core cannot import a script), and
 * - every built env value: the value of each `VITE_*` and `NEXT_PUBLIC_*` variable from the project's env files
 *   (`.env`, `.env.local`, `.env.production`, `.env.production.local`) and from the process that runs inspa. Those
 *   are the variables a Vite or Next build inlines into the bundle, so a value of one found in a shipped file is a
 *   value the build exposed to anyone with the link.
 *
 * Any hit blocks the publish. A finding names the file, line and column (a minified bundle is one long line, so the
 * column is what finds it) and what matched, with the value masked: the scan never repeats a secret it found.
 *
 * Every pattern is assembled from parts, as in the guard, so this file passes the guard's scan.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export interface ScanFile {
  /** POSIX path inside the snapshot. */
  path: string;
  data: Buffer | string;
}

export interface ScanFinding {
  file: string;
  line: number;
  column: number;
  /** What matched: a pattern's name (`Stripe API key`) or `built env value VITE_API_KEY`. */
  what: string;
  /** The match with all but its first four characters hidden. */
  masked: string;
}

const TOKEN = "[A-Za-z0-9]";
const DASHES = "-".repeat(5);
const j = (...parts: string[]) => parts.join("");

/** Credential shapes: mirrors `PATTERNS` in `scripts/credential-literals.mjs`; change both together. */
export const CREDENTIAL_PATTERNS: readonly { name: string; re: RegExp }[] = [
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
  { name: "bearer token", re: new RegExp(j("\\b[Bb]earer", "\\s+", "(?=[A-Za-z0-9._~+/=-]*[0-9])", "[A-Za-z0-9._~+/=-]{12,}"), "g") },
  { name: "API key header", re: new RegExp(j("\\bx-api", "-key[\"']?\\s*[:=]\\s*[\"']?", TOKEN, "{8,}"), "gi") },
  { name: "credentials in a URL", re: new RegExp(j("\\b[a-z][a-z0-9+.-]*:", "//", "[^\\s/:@'\"`<>${}*]+", ":", "[^\\s/@'\"`<>${}*]+", "@"), "g") },
  { name: "token in a URL", re: new RegExp(j("\\b[a-z][a-z0-9+.-]*:", "//", "[A-Za-z0-9_-]{16,}", "@"), "g") },
  { name: "private key header", re: new RegExp(j(DASHES, "BEGIN ", "[A-Z0-9 ]*PRIVATE KEY", DASHES), "g") },
];

/** The variables a build inlines into client code. */
export const BUILT_ENV_PREFIXES = ["VITE_", "NEXT_PUBLIC_"] as const;
/** The env files a production build reads, in Vite's and Next's order (later wins). */
export const BUILT_ENV_FILES = [".env", ".env.production", ".env.local", ".env.production.local"] as const;
/** Shorter values (`1`, `dev`, `us-east`) are too common to mean anything when found. */
const MIN_ENV_VALUE = 8;

const isBuiltEnvName = (name: string) => BUILT_ENV_PREFIXES.some((p) => name.startsWith(p));

/** Parse a dotenv file: `KEY=value`, `export KEY=value`, quotes stripped, `#` comments ignored. */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (!m) continue;
    let value = m[2]!.trim();
    const q = value[0];
    if ((q === '"' || q === "'" || q === "`") && value.lastIndexOf(q) > 0) value = value.slice(1, value.lastIndexOf(q));
    else value = value.replace(/\s+#.*$/, "");
    out[m[1]!] = value;
  }
  return out;
}

/**
 * The built env values of the project at `root`: `VITE_*` / `NEXT_PUBLIC_*` from its env files and from `processEnv`
 * (default `process.env`), keyed by name. Values that cannot identify anything (short, `true`/`false`, a number)
 * are left out.
 */
export function readBuiltEnv(root: string, processEnv: Record<string, string | undefined> = process.env): Map<string, string> {
  const all: Record<string, string> = {};
  for (const file of BUILT_ENV_FILES) {
    const p = path.join(root, file);
    if (existsSync(p)) Object.assign(all, parseDotenv(readFileSync(p, "utf8")));
  }
  for (const [k, v] of Object.entries(processEnv)) if (v !== undefined) all[k] = v;
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(all)) {
    if (!isBuiltEnvName(k)) continue;
    const value = v.trim();
    if (value.length < MIN_ENV_VALUE || /^(?:true|false|null|undefined)$/i.test(value) || /^-?\d+(?:\.\d+)?$/.test(value)) continue;
    out.set(k, value);
  }
  return out;
}

/** `sk_l…` style: the first four characters, then an ellipsis. */
export function maskSecret(value: string): string {
  return value.length <= 4 ? "…" : `${value.slice(0, 4)}…`;
}

const BINARY = /\.(?:png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|mp4|webm|mov|wasm)$/i;

function lineAndColumn(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let start = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < index; i = text.indexOf("\n", i + 1)) {
    line++;
    start = i + 1;
  }
  return { line, column: index - start + 1 };
}

/**
 * Every finding in `files`, in file then reading order. `env` is the built env to look for (see {@link readBuiltEnv}).
 * Binary assets (images, fonts, media) are not read; every other file is, as UTF-8.
 */
export function scanSnapshot(files: readonly ScanFile[], env: ReadonlyMap<string, string> = new Map()): ScanFinding[] {
  const out: ScanFinding[] = [];
  for (const f of files) {
    if (BINARY.test(f.path)) continue;
    const text = typeof f.data === "string" ? f.data : f.data.toString("utf8");
    const found: ScanFinding[] = [];
    for (const { name, re } of CREDENTIAL_PATTERNS) {
      for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
        found.push({ file: f.path, ...lineAndColumn(text, m.index), what: name, masked: maskSecret(m[0]) });
      }
    }
    for (const [name, value] of env) {
      for (let i = text.indexOf(value); i !== -1; i = text.indexOf(value, i + value.length)) {
        found.push({ file: f.path, ...lineAndColumn(text, i), what: `built env value ${name}`, masked: maskSecret(value) });
      }
    }
    out.push(...found.sort((a, b) => a.line - b.line || a.column - b.column));
  }
  return out;
}

/** `dist/assets/index-abc.js:1:2045: built env value VITE_API_KEY (sk_l…)`: the line a blocked publish prints. */
export function describeScanFinding(f: ScanFinding): string {
  return `${f.file}:${f.line}:${f.column}: ${f.what} (${f.masked})`;
}
