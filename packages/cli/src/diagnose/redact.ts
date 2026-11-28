/**
 * One place that takes secrets out of a dev server's output before a person sees it (#1575).
 *
 *   const redact = createRedactor({ files, env });   // files: the project folder, env: the environment
 *   redact(text)                                     // the same text, secrets replaced
 *
 * Used for everything Inspa shows of what a project printed: the start-failure diagnosis and its
 * evidence (`diagnoseStartFailure`, so `inspa` and `inspa doctor`), and the launcher's Details log.
 * Pure: file reads go through the injected `ProjectFiles`, the environment is passed in. Never throws.
 * A replacement never adds or removes a line break, so text can be redacted whole and split after.
 *
 * ## By known value: `<NAME>` in place of the value
 * The rule (#1575): no env value, of any length, reaches the output unless it is provably not a secret (the list
 * under "Deliberately not redacted").
 * - Every value of every env file in the project folder: `.env` and any `.env.*` (`.env.local`,
 *   `.env.production`, `.env.test`, the example files too: people paste real keys into them).
 * - Every value of the environment the dev server inherits (`env`), but for the standard variables of the
 *   system, the shell, the terminal and the package manager (`HOME`, `USER`, `LANG`, `TERM_*`, `npm_package_*`,
 *   ...: `STANDARD_ENV`) whose name does not look secret. A name that looks secret (`*KEY*`, `*TOKEN*`,
 *   `*SECRET*`, `*PASS*`, `*PW`, `*AUTH*`, `*DSN*`, `*CREDENTIAL*`, `*_URL`, `PIN`, `OTP`, ...) is never standard.
 * - Where it is masked (the founder's bar for #1652, #1575): a value of 6 characters or more is masked wherever
 *   it appears, whatever its case (`DB_PASSWORD=xqzvbnwrtkpl`). Two exceptions are masked only where shown as the
 *   variable's value: a value under 6 characters (`DB_PIN=42`, `API_SECRET=src`, `OWNER=Users`), and a common path
 *   or setting word from the fixed list `COMMON_WORDS` (`public`, `assets`, `components`, `production`, ...) held
 *   by a variable whose name does not look secret. A secret-named variable's value of 6+ characters is masked
 *   everywhere even when it is on that list (`API_SECRET=production`). "Shown as the variable's value" is: `NAME=value`, `NAME: value`, `"name": "value"`, `--name value`, `--name=value`,
 *   `?name=value`, or the variable's own name followed by the value (`DB_PIN 42`). Never as a piece of other text:
 *   `ls src/App.tsx` and `/Users/you/keys` stay as they are.
 *   Accepted residual: such a short secret, printed somewhere without its name, is not masked there.
 * - Each value is looked for as written, unescaped (a double-quoted `"a\nb"`), line by line when it has
 *   several lines, JSON-escaped, and URL-encoded. A value inside quotes is found as the value itself.
 *   For a URL with credentials, a query or a fragment, its user name, password, query values and fragment values
 *   are looked for too.
 *
 * ## By pattern: `***` in place of the secret
 * - `Authorization:` headers, `Bearer` / `Basic` / `Token` followed by a token, `Cookie`, `Set-Cookie`,
 *   `X-Api-Key` headers.
 * - Keys by their prefix: Stripe (`sk_live_`, `sk_test_`, `rk_`, `whsec_`), OpenAI and Anthropic (`sk-`),
 *   GitHub (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`), GitLab (`glpat-`), Slack (`xox?-`),
 *   AWS access key ids (`AKIA`, `ASIA`), Google (`AIza`), npm (`npm_`), SendGrid (`SG.`), JSON web tokens
 *   (`eyJ...`), and PEM private key blocks.
 * - Credentials in a URL: `scheme://user:<password>@host` and `scheme://<token>@host`.
 * - `NAME=value` and `"name": "value"` where the name says secret, token, password, api key or private key
 *   (a value of 2 characters or more, so `API_SECRET=src` is masked on its own line). A "value" that starts with
 *   `=` is an operator: `password === undefined` and `token == null` in a code frame are left alone.
 *
 * ## Deliberately not redacted: values that are provably not secrets
 * - A value of one character (`1`, `y`): there is no secret in one character.
 * - Setting words: `true`/`false`, `yes`/`no`, `localhost`, `development`/`production`/`test`, `dev`/`prod`, log
 *   levels, package manager names. For a secret-named variable only the on/off words (`AUTH=off`,
 *   `USE_AUTH=true`, `null`, `undefined`, `none`): `API_SECRET=production` is a secret and masked everywhere, and a
 *   weak password that is also a setting word (`DB_PASS=test`, `ADMIN_PWD=dev`, `SIGNING_KEY=prod`) is masked where
 *   it is shown as that variable's value, like any other short value.
 * - For a name that does not look secret: numbers of 1-5 digits and ports, versions and IP addresses (`PORT=5432`,
 *   `1.22.4`, `127.0.0.1`; a longer digit string such as a card or account number is masked everywhere), file paths
 *   (`LOG_DIR=./logs`), and URLs with no credentials, no query and no long token in their path
 *   (`http://localhost:3000`; a fragment that carries a `name=value` or a long token, `#access=<token>`, is
 *   looked at like a query). They are what the diagnosis is read from ("port 5432", "connect ECONNREFUSED
 *   127.0.0.1"), and hiding them would hide the cause. A secret-named variable keeps only its credential-free
 *   URL (`GITHUB_API_URL`): its number (`PIN=4821`) and its path are masked (`KEY_FILE=/keys/<token>`, and each
 *   token-like piece of it, 12+ characters with a digit or both cases, wherever it appears alone; `keys` is never
 *   masked).
 * - `PWD`, `OLDPWD` and `INIT_CWD`, whose names look secret and which hold the current folders.
 * - The standard environment variables (`STANDARD_ENV`: `HOME`, `PATH`, `USER`, `LANG`, `SHELL`, `TERM`, ...):
 *   the output is full of them and they are not secrets.
 * - A secret that is in no env file, not in the environment, and matches no pattern (a password
 *   hard-coded in the project's source and printed by it), and transformed secrets (base64 of a key, a
 *   hash). Nothing here can know those. The output is still only shown on the user's own machine.
 */

/** The file reads the redactor needs. `ProjectFiles` (./start-failure.ts) fits. */
export interface RedactFiles {
  readFile(relPath: string): string | null;
  /** The names in the project folder itself, to find every `.env.*`. Without it, a fixed list is tried. */
  list?(): string[];
}

export interface RedactOptions {
  files?: RedactFiles;
  /** The environment the dev server ran with, usually `process.env`. */
  env?: Record<string, string | undefined>;
}

/** Shortest value that is replaced wherever it appears; a shorter one only where it is shown as its variable's value. */
export const MIN_SECRET_LENGTH = 6;

/**
 * Common path and setting words (#1575): a value on this list, held by a variable whose name does not look secret,
 * is masked only where it is shown as that variable's value, so it does not wreck paths and messages. A fixed
 * vocabulary, not "any lowercase word": `xqzvbnwrtkpl` or a passphrase of dictionary words is masked everywhere.
 * Words under 6 characters (`src`, `keys`, `Users`, `dist`, `true`) need no entry: every short value is treated so.
 */
export const COMMON_WORDS: ReadonlySet<string> = new Set([
  "public", "assets", "static", "source", "sources", "build", "builds", "output", "dist", "users", "home", "library",
  "applications", "documents", "desktop", "downloads", "projects", "project", "workspace", "workspaces", "packages",
  "package", "components", "component", "modules", "node_modules", "vendor", "scripts", "styles", "images", "fonts",
  "config", "configs", "settings", "examples", "example", "fixtures", "templates", "server", "client", "frontend",
  "backend", "website", "webapp", "default", "defaults", "enabled", "disabled", "development", "production",
  "staging", "testing", "preview", "localhost", "verbose", "warning", "silent", "always", "never", "manual",
]);

function isCommonWord(value: string): boolean {
  return COMMON_WORDS.has(value.toLowerCase());
}

const KNOWN_ENV_FILES = [
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.production",
  ".env.production.local",
  ".env.test",
  ".env.test.local",
  ".env.staging",
  ".env.preview",
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.dist",
  ".env.local.example",
];

const SECRET_NAME =
  /KEY|TOKEN|SECRET|PASS|PWD|PW$|CREDENTIAL|AUTH|DSN|PRIVATE|SIGNATURE|COOKIE|SESSION|SALT|CERT|WEBHOOK|CONNECTION|_UR[LI]$|^UR[LI]$|(?:^|_)(?:PIN|OTP|CVV|CVC)(?:_|$)/i;
/**
 * The environment's standard variables, by name: the system, the shell, the terminal, locale, Node and the package
 * manager, and Inspa's own settings (`INSPA_AGENT`). Their values are not secrets (a name that looks secret is never
 * taken as standard: `INSPA_CLOUD_TOKEN` is masked).
 */
const STANDARD_ENV =
  /^(?:HOME|PATH|USER|USERNAME|LOGNAME|SHELL|SHLVL|LANG|LANGUAGE|LC_\w+|TERM|TERM_\w+|COLORTERM|COLUMNS|LINES|TMPDIR|TMP|TEMP|TZ|EDITOR|VISUAL|PAGER|HOSTNAME|HOST|DISPLAY|MANPATH|INFOPATH|NODE|NODE_ENV|NODE_PATH|NO_COLOR|FORCE_COLOR|CI|BROWSER|COMMAND_MODE|LaunchInstanceID|XPC_\w+|__CF\w+|__CFBundleIdentifier|SSH_AUTH_SOCK|HOMEBREW_\w+|NVM_\w+|XDG_\w+|ITERM_\w+|COLORFGBG|LSCOLORS|LS_COLORS|npm_package_\w+|npm_lifecycle_\w+|npm_config_\w+|npm_node_execpath|npm_execpath|npm_command|INSPA_\w+|INPLACE_\w+|_)$/;
/** Names that match {@link SECRET_NAME} and are not secrets: the shell's current and previous folder. */
const NOT_SECRET_NAME = /^(?:PWD|OLDPWD|INIT_CWD)$/;
/** A file path, which is a setting unless a secret-named variable holds it (`KEY_FILE=/keys/<token>`). */
const PATH_VALUE = /^(?:(?:\.{0,2}|~)\/[\w./@ -]*|[A-Za-z]:\\[\w.\\/@ -]*)$/;

const SEPARATOR = /[/:@=?&\s]/;
const SEPARATORS = /[/:@=?&\s]+/;

/**
 * A piece of a secret value that is a secret on its own: 12 or more characters with a digit or both cases
 * (`a8F3...`). Ordinary path words (`keys`, `srv`, `Users`, `node_modules`) are not.
 */
export function isTokenLike(piece: string): boolean {
  return piece.length >= 12 && (/\d/.test(piece) || (/[a-z]/.test(piece) && /[A-Z]/.test(piece)));
}

/** True when the variable's name says it holds a secret (and it is not one of the shell's folder variables). */
export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name) && !NOT_SECRET_NAME.test(name);
}

const SETTING_WORD =
  /^(?:true|false|yes|no|on|off|null|undefined|none|localhost|development|production|test|testing|staging|preview|local|dev|prod|default|auto|debug|info|warn|warning|error|silent|verbose|trace|utf-?8|node|npm|pnpm|yarn|bun)$/i;

/** The only setting words a secret-named variable may show: on and off. `DB_PASS=test` and `SIGNING_KEY=prod` are passwords. */
const ON_OFF_WORD = /^(?:true|false|yes|no|on|off|null|undefined|none)$/i;

/** A value that is a setting and not a secret (see the header). */
function isPlainSetting(value: string): boolean {
  if (SETTING_WORD.test(value)) return true;
  // Small numbers and ports (1-5 digits), versions and IP addresses (digits joined by dots or colons). A longer digit
  // string (`CARD_NUMBER=4111...`, `ACCOUNT_REF=983274`) is not a setting: it is masked everywhere (#1575).
  if (/^\d{1,5}$/.test(value) || /^\d+(?:[.:]\d+)+$/.test(value)) return true;
  if (/^(?:\.{0,2}|~)\/[\w./@ -]*$/.test(value) || /^[A-Za-z]:\\[\w.\\/@ -]*$/.test(value)) return true; // a path
  // An address is a setting, unless it carries credentials, a query, or a long token in its path (a webhook URL).
  return isPlainUrl(value);
}

function parseUrl(value: string): URL | null {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * A URL with no credentials, no query and no long token in its path or fragment: an address, not a secret.
 * A fragment with a `name=value` in it (`#access=<token>`) counts as a query; a route (`#/settings`) does not.
 */
function isPlainUrl(value: string): boolean {
  const url = parseUrl(value);
  if (!url || /=/.test(url.hash)) return false;
  return !url.username && !url.password && !url.search && `${url.pathname}/${url.hash.slice(1)}`.split("/").every((part) => part.length < 20);
}

/** The secrets a URL's fragment can carry: the values of `#a=1&b=2`, or the long or token-like parts of `#/cb/<token>` (a route's own words are not). */
function fragmentValues(url: URL): string[] {
  const fragment = url.hash.slice(1);
  if (fragment.includes("=")) return [...new URLSearchParams(fragment).values()];
  return fragment.split("/").filter((part) => part.length >= 20 || isTokenLike(part));
}

interface EnvValue {
  name: string;
  /** The value as the app receives it. */
  value: string;
  /** The value as it is written in the file (inside its quotes), when that differs. */
  written: string;
}

/**
 * `NAME=value` entries of a dotenv file: quotes dropped, `\n` and friends unescaped in double quotes, quoted values may
 * span lines. A quote that is never closed makes a one-line value (with and without the quote), as dotenv reads it.
 */
export function parseEnvFile(text: string): EnvValue[] {
  const out: EnvValue[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*(.*)$/.exec(lines[i]!);
    if (!m) continue;
    const name = m[1]!;
    let rest = m[2]!;
    const quote = /^["'`]/.exec(rest)?.[0];
    if (!quote) {
      const value = rest.replace(/\s+#.*$/, "").trim();
      out.push({ name, value, written: value });
      continue;
    }
    const first = i;
    const line = rest;
    rest = rest.slice(1);
    let end = closingQuote(rest, quote);
    // A quoted value can run over several lines.
    while (end < 0 && i + 1 < lines.length) {
      rest += `\n${lines[++i]!}`;
      end = closingQuote(rest, quote);
    }
    if (end < 0) {
      // The quote never closes: as dotenv reads it, the value is this one line, quote included, and the lines after
      // it are entries of their own. Taking the rest of the file as this value would hide every later value.
      i = first;
      const value = line.replace(/\s+#.*$/, "").trim();
      out.push({ name, value, written: value.slice(1) });
      continue;
    }
    const written = rest.slice(0, end);
    const value = quote === '"' ? written.replace(/\\([nrt"\\])/g, (_, c: string) => (c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c)) : written;
    out.push({ name, value, written });
  }
  return out;
}

function closingQuote(text: string, quote: string): number {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\" && quote === '"') i++;
    else if (text[i] === quote) return i;
  }
  return -1;
}

/** Every spelling of `value` that output can carry (see the header). */
function forms(value: string): string[] {
  // A value of several lines is looked for line by line: one label for all of it would drop line breaks.
  const out = new Set<string>(value.split(/\r?\n/).map((line) => line.trim()));
  out.add(JSON.stringify(value).slice(1, -1));
  try {
    out.add(encodeURIComponent(value));
  } catch {
    /* a lone surrogate: no encoded form */
  }
  const url = parseUrl(value);
  if (url) {
    for (const part of [url.username, url.password, ...new URLSearchParams(url.search).values(), ...fragmentValues(url)]) {
      // A short user name (`app`, `pg`) is a name, not a secret: masking it as a word would hit `team-app`.
      if (!part || (part === url.username && part.length < MIN_SECRET_LENGTH)) continue;
      out.add(part);
      try {
        out.add(decodeURIComponent(part));
      } catch {
        /* not an encoding */
      }
    }
  }
  return [...out];
}

function read(files: RedactFiles, name: string): string | null {
  try {
    return files.readFile(name);
  } catch {
    return null;
  }
}

function envFileNames(files: RedactFiles): string[] {
  let listed: string[];
  try {
    listed = (files.list?.() ?? []).filter((n) => /^\.env(?:\..+)?$/.test(n));
  } catch {
    listed = [];
  }
  return [...new Set([...KNOWN_ENV_FILES, ...listed])];
}

/** The known secrets: `long` as [text to find anywhere, its label], longest first; `anchored` as [name, value]: only where shown as that variable's value. */
function knownSecrets(opts: RedactOptions): { long: [string, string][]; anchored: [string, string][] } {
  const found = new Map<string, string>();
  const anchored = new Map<string, [string, string]>();
  const anchor = (name: string, value: string) => anchored.set(`${name}\u0000${value}`, [name, value]);
  const add = (name: string, value: string, fromFile: boolean) => {
    if (!value || NOT_SECRET_NAME.test(name)) return;
    const secretName = SECRET_NAME.test(name);
    // The environment's standard variables (HOME, LANG, TERM_PROGRAM): not secrets.
    if (!fromFile && !secretName && STANDARD_ENV.test(name)) return;
    // A secret-named value with separators (`/keys/<token>`, `https://user:<token>@host`): each token-like
    // piece of it is a secret too, wherever it appears on its own (`vite --base /srv/<token>/`).
    if (SECRET_NAME.test(name) && SEPARATOR.test(value)) {
      for (const piece of value.split(SEPARATORS)) if (isTokenLike(piece) && !found.has(piece)) found.set(piece, `<${name}>`);
    }
    // Where the value came from decides, not its shape: a secret-named variable's path is masked too.
    const secretPath = SECRET_NAME.test(name) && PATH_VALUE.test(value.trim()) && value.trim().length >= 2;
    if (secretPath) {
      const v = value.trim();
      if (v.length >= MIN_SECRET_LENGTH) {
        if (!found.has(v)) found.set(v, `<${name}>`);
      } else anchor(name, v);
      return;
    }
    // Provably not a secret (see the header).
    // A secret-named variable keeps only on/off words (`true`, `off`) and plain URLs: `API_SECRET=production` is masked
    // everywhere, and a short setting word (`DB_PASS=test`, `SIGNING_KEY=prod`) where it is shown as the variable's value.
    const notSecret = (v: string) => v.length < 2 || (secretName ? ON_OFF_WORD.test(v) || isPlainUrl(v) : isPlainSetting(v));
    if (notSecret(value.trim())) return;
    for (const form of forms(value)) {
      if (notSecret(form)) continue;
      if (form.length >= MIN_SECRET_LENGTH && (secretName || !isCommonWord(form))) {
        if (!found.has(form)) found.set(form, `<${name}>`);
      } else anchor(name, form);
    }
  };
  if (opts.files) {
    for (const file of envFileNames(opts.files)) {
      const text = read(opts.files, file);
      if (text === null) continue;
      for (const entry of parseEnvFile(text)) {
        add(entry.name, entry.value, true);
        if (entry.written !== entry.value) add(entry.name, entry.written, true);
      }
    }
  }
  for (const [name, value] of Object.entries(opts.env ?? {})) {
    if (typeof value === "string") add(name, value, false);
  }
  return { long: [...found].sort((a, b) => b[0].length - a[0].length), anchored: [...anchored.values()].sort((a, b) => b[1].length - a[1].length) };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The spellings of a variable's name in output: as written, lower case, kebab case, camel case. */
function nameSpellings(name: string): { all: string[]; flags: string[] } {
  const lower = name.toLowerCase();
  const kebab = lower.replace(/_/g, "-");
  const camel = lower.replace(/[_-]([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
  return { all: [...new Set([name, lower, kebab, camel])], flags: [...new Set([kebab, lower])] };
}

/**
 * The value, where it is shown as the variable's value (see the header): after `NAME=`, `NAME:`, `"name": "`,
 * `--name `, `--name=`, `?name=`, or the variable's own (upper-case) name and a space. Never inside other text.
 */
function anchoredPatterns(entries: [string, string][]): [RegExp, string][] {
  const after = "(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])";
  const before = "(?<![A-Za-z0-9_-])";
  const out: [RegExp, string][] = [];
  for (const [name, value] of entries) {
    const v = escapeRegExp(value);
    const { all, flags } = nameSpellings(name);
    const names = all.map(escapeRegExp).join("|");
    const label = `$1<${name}>`;
    out.push([new RegExp(`(${before}(?:--)?(?:${names})["'\`]?\\s*[=:]\\s*["'\`]?)${v}${after}`, "g"), label]);
    out.push([new RegExp(`(${before}--(?:${flags.map(escapeRegExp).join("|")})\\s+["'\`]?)${v}${after}`, "g"), label]);
    if (/^[A-Z][A-Z0-9_]*$/.test(name)) out.push([new RegExp(`(${before}${escapeRegExp(name)}\\s+(?:is\\s+)?["'\`]?)${v}${after}`, "g"), label]);
  }
  return out;
}

const VALUE_CHAR = "[A-Za-z0-9._~+/=-]";

/** [pattern, replacement]: applied in order, after the known values. */
const PATTERNS: [RegExp, string | ((match: string, ...groups: string[]) => string)][] = [
  // A PEM private key: its first line stays, so the reader sees what was there. Line count is kept.
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    (block) =>
      block
        .split("\n")
        .map((line, i) => (i === 0 ? line.replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----).*/, "$1 ***") : "***"))
        .join("\n"),
  ],
  [new RegExp(`\\b((?:proxy-)?authorization["']?\\s*[:=]\\s*["']?)(?:(Bearer|Basic|Token|Digest)\\s+)?[^\\s"',;]+`, "gi"), (_m, head, scheme) => `${head}${scheme ? `${scheme} ` : ""}***`],
  [new RegExp(`\\b(Bearer|Basic)\\s+${VALUE_CHAR}{8,}`, "g"), "$1 ***"],
  [/\b((?:set-)?cookie|x-api-key|x-auth-token|api-key)(["']?\s*:\s*["']?)[^\r\n"']+/gi, "$1$2***"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "***"],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/g, "***"],
  [/\bwhsec_[A-Za-z0-9]{8,}/g, "***"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "***"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "***"],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, "***"],
  [/\bxox[abeprs]-[A-Za-z0-9-]{10,}/g, "***"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "***"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "***"],
  [/\bnpm_[A-Za-z0-9]{30,}/g, "***"],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, "***"],
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:'"`]*:[^\s/@'"`]*@/gi, "$1***:***@"],
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:'"`]{4,}@/gi, "$1***@"],
  // NAME=value / "name": "value" for a name that says what it holds. Code is left alone: a call (`token = getToken()`),
  // and a comparison, where what follows the first `=` is an operator and not a value (`password === undefined`).
  [
    /\b([A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|passphrase|api[_-]?key|private[_-]?key|access[_-]?key|(?<![a-z])(?:pin|otp|cvv|cvc)(?![a-z]))[A-Za-z0-9_.-]*["']?\s*[=:]\s*)(["']?)(?!=)([^\s"',;(){}<>]{2,})/gi,
    (match, head, quote, value, offset, whole) => {
      const call = (whole as unknown as string)[(offset as unknown as number) + match.length] === "(";
      // A PIN or one-time code is digits: a number is only a non-secret word for other names (`token=1`).
      const digits = /(?<![a-z])(?:pin|otp|cvv|cvc)(?![a-z])/i.test(head as unknown as string);
      const word = /^(?:true|false|yes|no|on|off|ok|null|undefined|none|\*+|is|was|not|has|must|required|missing|expired|invalid)$/i.test(value) || (!digits && /^\d{1,3}$/.test(value));
      return call || word ? match : `${head}${quote}***`;
    },
  ],
];

/** Build the redactor for a project and an environment. See the header for what it does and does not replace. */
export function createRedactor(opts: RedactOptions = {}): (text: string) => string {
  let secrets: { long: [string, string][]; anchored: [string, string][] };
  let anchored: [RegExp, string][];
  try {
    secrets = knownSecrets(opts);
    anchored = anchoredPatterns(secrets.anchored);
  } catch {
    secrets = { long: [], anchored: [] };
    anchored = [];
  }
  return (text) => {
    let out = String(text ?? "");
    for (const [value, label] of secrets.long) if (out.includes(value)) out = out.split(value).join(label);
    for (const [pattern, label] of anchored) out = out.replace(pattern, label);
    for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement as never);
    return out;
  };
}
