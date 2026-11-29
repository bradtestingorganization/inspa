/**
 * The publish scan for a share-link snapshot (#445, master doc › Canvas screens › E15 › FR-17 "No secrets"): before a
 * snapshot leaves the machine, every file in it is searched for
 * - anything shaped like a credential (the same shapes the repository's own guard refuses,
 *   `scripts/credential-literals.mjs`, mirrored here because core cannot import a script), and
 * - every built env value: each value of each `VITE_*` and `NEXT_PUBLIC_*` variable in the project's env files
 *   (`.env`, `.env.local`, `.env.production`, `.env.production.local`) and in the process that runs inspa, plus a
 *   vite.config's own `envPrefix` and `envDir` (read from the app's resolved config, build.ts). Those are the variables a Vite or Next build inlines into the bundle, so a value of one found in a shipped file is a
 *   value the build exposed to anyone with the link. Every file's value is searched for, not only the one that wins
 *   (Vite and Next read the files in opposite orders), and a value with `$VAR` / `${VAR}` references is searched for
 *   expanded too, as dotenv-expand does for both, so a server-only secret a `VITE_` key refers to is found.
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
/**
 * The env files a production build reads, in Vite's order (`getEnvFilesForMode`: later wins); Next reads the same four
 * the other way round (first wins). {@link readBuiltEnv} searches for every file's value, so the order only decides
 * what a `$VAR` reference expands to.
 */
export const BUILT_ENV_FILES = [".env", ".env.local", ".env.production", ".env.production.local"] as const;
/** Shorter values (`1`, `dev`, `us-east`) are too common to mean anything when found. */
const MIN_ENV_VALUE = 8;

/** What the app's own build config says about env (build.ts `builtEnvOptions`). */
export interface BuiltEnvOptions {
  /**
   * More prefixes the build inlines (a vite.config `envPrefix` such as `APP_`). `VITE_` and `NEXT_PUBLIC_` are always
   * searched for too: over-scanning only costs a false alarm, under-scanning publishes a secret.
   */
  prefixes?: readonly string[];
  /** Folders the build reads its env files from (a vite.config `envDir`), relative to `root` or absolute. */
  envDirs?: readonly string[];
}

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
 * `value` with its `$VAR`, `${VAR}`, `${VAR:-default}`, `${VAR-default}`, `${VAR:+alt}` and `${VAR+alt}` references
 * resolved from `lookup` and `\$` unescaped: dotenv-expand's rules, which Vite (`loadEnv`) and Next (`@next/env`)
 * both apply. A reference that loops resolves to its default.
 */
export function expandDotenvValue(value: string, lookup: Readonly<Record<string, string | undefined>>): string {
  const ref = /(?<!\\)\$\{([^{}]+)\}|(?<!\\)\$([A-Za-z_][A-Za-z0-9_]*)/;
  let result = value;
  const seen = new Set<string>();
  for (let i = 0; i < 100; i++) {
    const m = ref.exec(result);
    if (!m) break;
    seen.add(result);
    const expression = m[1] ?? m[2]!;
    const op = /:\+|\+|:-|-/.exec(expression)?.[0];
    const [key = "", ...rest] = op ? expression.split(op) : [expression];
    const fallback = rest.join(op ?? "");
    const known = lookup[key];
    const replacement = op === ":+" || op === "+" ? (known ? fallback : "") : known && !seen.has(known) ? known : fallback;
    result = result.slice(0, m.index) + replacement + result.slice(m.index + m[0].length);
  }
  return result.replace(/\\\$/g, "$");
}

/** False for values too common to mean anything when found: short ones, `true`/`false`/`null`, numbers. */
const identifies = (value: string) => value.length >= MIN_ENV_VALUE && !/^(?:true|false|null|undefined)$/i.test(value) && !/^-?\d+(?:\.\d+)?$/.test(value);

/**
 * The built env values of the project at `root`, keyed by name: every value a `VITE_*` / `NEXT_PUBLIC_*` variable (or
 * one with a prefix from `opts.prefixes`) has in any of its env files ({@link BUILT_ENV_FILES}, in `root` and in each
 * of `opts.envDirs`) or in `processEnv` (default `process.env`). A value with
 * references is kept as written and expanded against the files merged in Vite's order, with and without
 * `processEnv` over them (the snapshot build runs with a bare env; the designer's own build may not). Values that
 * cannot identify anything are left out.
 */
export function readBuiltEnv(root: string, processEnv: Record<string, string | undefined> = process.env, opts: BuiltEnvOptions = {}): Map<string, string[]> {
  const prefixes = [...new Set([...BUILT_ENV_PREFIXES, ...(opts.prefixes ?? [])].filter(Boolean))];
  const isBuilt = (name: string) => prefixes.some((p) => name.startsWith(p));
  const readDir = (dir: string) => {
    const parsed: Record<string, string>[] = [];
    for (const file of BUILT_ENV_FILES) {
      const p = path.join(dir, file);
      if (existsSync(p)) parsed.push(parseDotenv(readFileSync(p, "utf8")));
    }
    return parsed;
  };
  const rootDir = path.resolve(root);
  const envDirs = [...new Set((opts.envDirs ?? []).map((d) => path.resolve(rootDir, d)))];
  // The files the build reads: the config's envDir when it has one, else the app's root. Every folder's values are
  // searched for; references expand against the files the build reads.
  const buildFiles = envDirs.length ? envDirs.flatMap(readDir) : readDir(rootDir);
  const files = envDirs.length && !envDirs.includes(rootDir) ? [...readDir(rootDir), ...buildFiles] : buildFiles;
  const merged: Record<string, string> = Object.assign({}, ...buildFiles);
  const withProcess: Record<string, string | undefined> = { ...merged, ...processEnv };
  const out = new Map<string, string[]>();
  const add = (name: string, raw: string) => {
    if (!isBuilt(name)) return;
    const candidates = raw.includes("$") ? [raw, expandDotenvValue(raw, merged), expandDotenvValue(raw, withProcess)] : [raw];
    for (const c of candidates) {
      const value = c.trim();
      if (!identifies(value)) continue;
      const list = out.get(name) ?? [];
      if (!list.includes(value)) list.push(value);
      out.set(name, list);
    }
  };
  for (const parsed of files) for (const [k, v] of Object.entries(parsed)) add(k, v);
  for (const [k, v] of Object.entries(processEnv)) if (v !== undefined) add(k, v);
  return out;
}

/**
 * `env` plus the values of `extra` that identify something (the rule {@link readBuiltEnv} keeps values by), each
 * under `label(name)`: a Next config's `env`, which is inlined whatever its names (next-export.ts).
 */
export function withExtraBuiltEnv(
  env: ReadonlyMap<string, string | readonly string[]>,
  extra: Readonly<Record<string, string>>,
  label: (name: string) => string = (n) => n,
): Map<string, string | readonly string[]> {
  const out = new Map(env);
  for (const [k, v] of Object.entries(extra)) {
    const value = v.trim();
    if (identifies(value)) out.set(label(k), [value]);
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
 * Every finding in `files`, in file then reading order. `env` is the built env to look for, one value or several per
 * name (see {@link readBuiltEnv}). Binary assets (images, fonts, media) are not read; every other file is, as UTF-8.
 */
export function scanSnapshot(files: readonly ScanFile[], env: ReadonlyMap<string, string | readonly string[]> = new Map()): ScanFinding[] {
  const values = [...env].flatMap(([name, v]) => (typeof v === "string" ? [v] : v).filter(Boolean).map((value) => [name, value] as const));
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
    for (const [name, value] of values) {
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
