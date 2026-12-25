/**
 * Stand-in settings: values for the settings (environment variables) an app needs and this computer does not have, so it
 * starts without its real keys. They go to the app's own server as environment only: no file of the project is written,
 * and a setting the person has given is never replaced.
 *
 * Which ones: those the project's example file names, and those its code can't do without (`process.env.X!`, a
 * `throw` when it is missing, a required line of a zod schema). A switch, a tracker's key and an optional setting that
 * only the code knows stay unset: setting one would turn something on.
 */
import { appwriteSetting } from "./appwrite.js";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ENV_EXAMPLE_FILES, ENV_REAL_FILES, parseEnv, PLACEHOLDER_RE } from "../launcher/env.js";

export interface AppSettings {
  /** Those Firebase is set up with (`apiKey: process.env.X`), and which each is. */
  firebase: Record<string, string>;
  /** Those that say which Appwrite it is, and what in it. */
  appwrite: Record<string, NonNullable<ReturnType<typeof appwriteSetting>>>;
  /** All the code names. */
  seen: string[];
  /** Settings with no value here, that the app needs. */
  needed: string[];
  /** Values the person gave, by name. */
  real: Record<string, string>;
  /** What the example files give, placeholders left out. */
  example: Record<string, string>;
  /** How the code checks each one (`url`, `email`, `number`), when it says. */
  kinds: Record<string, string>;
}

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "coverage", "public", "e2e", "tests", "test", "__tests__", "docs", "scripts"]);
const MAX_FILES = 4000;
const MAX_BYTES = 300_000;
/** Set by the shell, the package manager or the framework itself. */
const NOT_THE_APPS =
  /^(?:NODE_|npm_|CI$|PATH$|HOME$|PWD$|PORT$|HOST$|HOSTNAME$|TZ$|VERCEL|NETLIFY|CF_|RAILWAY|RENDER|AWS_(?:LAMBDA|EXECUTION)|NEXT_(?:RUNTIME|PHASE|TELEMETRY|PRIVATE)|TURBO|__|BROWSER$|EDITOR$|INSPA_|GITHUB_(?:ACTIONS|SHA|REF)|PLAYWRIGHT|VITEST|JEST|STORYBOOK|DOCKER|KUBERNETES)/;
/** Where the made-up Clerk instance would be. */
export const CLERK_HOST = "stand-in.clerk.accounts.dev";
/** Trackers, and switches that turn something on or off. */
const LEAVE_UNSET =
  /SENTRY|POSTHOG|ANALYTICS|_GA_|GTM|GTAG|MIXPANEL|SEGMENT|AMPLITUDE|DATADOG|LOGTAIL|AXIOM|BETTER_?STACK|LOGFLARE|NEW_?RELIC|UMAMI|PLAUSIBLE|OTEL|TELEMETRY|CHECKLY|CODECOV|CROWDIN|ARCJET|HOTJAR|INTERCOM|CRISP|(?:^|_)DSN$|^(?:DISABLE|ENABLE|SKIP|USE|IS|BUILD|DEBUG|ANALYZE|MAINTENANCE)(?:_|$)|_(?:ENABLED?|DISABLED?|DEBUG|FLAG)$/;
/** An extra service the app does without: only given when the code insists. */
const EXTRA = /REDIS|^KV_|UPSTASH|_PROXY$|^PROXY_|MEMCACHED?|RECAPTCHA|TURNSTILE/;

/** A package, and the settings it reads. */
const READ_BY_PACKAGES = [
  ["@clerk/nextjs", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"],
  ["next-auth", "AUTH_SECRET", "NEXTAUTH_SECRET"],
  ["better-auth", "BETTER_AUTH_SECRET", "AUTH_SECRET"],
] as const;

export function* codeFiles(dirs: readonly string[]): Generator<string> {
  let left = MAX_FILES;
  const todo = [...dirs];
  for (let dir = todo.shift(); dir !== undefined; dir = todo.shift()) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) todo.push(path.join(dir, e.name));
      } else if (/\.(?:[cm]?[jt]sx?|prisma)$/.test(e.name) && !/\.(?:test|spec|stories)\./.test(e.name)) {
        if (left-- <= 0) return;
        yield path.join(dir, e.name);
      }
    }
  }
}

/**
 * How one file uses settings: `needed` can't be missing, `seen` are all it names.
 * `MAP: process.env.MAP` (a config object handing them on) says nothing either way.
 */
export function readUses(code: string): { needed: Set<string>; seen: Set<string>; kinds: Record<string, string> } {
  const needed = new Set<string>();
  const seen = new Set<string>();
  const kinds: Record<string, string> = {};
  for (const m of code.matchAll(/(?:process\.env|import\.meta\.env|\benv)(?:\.([A-Z][A-Z0-9_]+)|\[\s*["'`]([A-Z][A-Z0-9_]+)["'`]\s*\])/g)) {
    const name = (m[1] ?? m[2])!;
    seen.add(name);
    const before = code.slice(Math.max(0, m.index - 60), m.index);
    const after = code.slice(m.index + m[0].length, m.index + m[0].length + 240);
    if (/!\s*$/.test(before) && /^\s*(?:\|\|[^{;]*)?\)\s*\{?\s*(?:[\w.]*(?:error|log)\([^;]*;\s*)?throw\b/.test(after)) needed.add(name);
    else if (/^(?:!(?!=)|\s+as\s+string\b)/.test(after)) needed.add(name);
    else if (/^\s*\?\?\s*throw/.test(after)) needed.add(name);
    else {
      // `const URI = process.env.URI`, and further on `if (!URI) throw`.
      const own = /\b(?:const|let|var)\s+(\w+)(?:\s*:\s*[\w\s|]+)?\s*=\s*$/.exec(before)?.[1];
      if (own && new RegExp(`if\\s*\\(\\s*!${own}\\s*\\)\\s*\\{?\\s*(?:[\\w.]*(?:error|log)\\([^;]*;\\s*)?(?:throw|process\\.exit)\\b`).test(code))
        needed.add(name);
    }
  }
  for (const m of code.matchAll(/\{([^{}]*)\}\s*=\s*process\.env\b/g)) for (const [, name] of m[1]!.matchAll(/(?:^|,)\s*([A-Z][A-Z0-9_]+)/g)) seen.add(name!);
  // `switch (process.env.PAY_ENV) { case "sandbox":`: a word the code knows, the one for trying things out.
  for (const name of seen) {
    const word = /_(?:ENV|ENVIRONMENT|MODE)$/.test(name) && ["sandbox", "test", "development"].find((w) => new RegExp(`["'\`]${w}["'\`]`).test(code));
    if (word) kinds[name] = `=${word}`;
  }
  // Redis over the web, that the code can't start without.
  for (const m of code.matchAll(/new Redis\(\s*\{[^}]*\}/g))
    for (const [, name] of m[0].matchAll(/process\.env\.([A-Z]\w+)/g))
      if (!new RegExp(`(?:if\\s*\\([^)]*|\\?\\s*new Redis[^;]*|&&[^;]*)process\\.env\\.${name}|process\\.env\\.${name}\\s*(?:&&|\\?[^.])`).test(code))
        needed.add(name!);
  if (/\bRedis\.fromEnv\(/.test(code) && !/if\s*\([^)]*(?:UPSTASH|KV_REST)/.test(code))
    for (const n of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) needed.add(n);
  // A service's library that throws when it gets no key, wherever it says so.
  for (const m of code.matchAll(/new (?:Stripe|Resend|OpenAI|Anthropic)\(\s*(?:\{\s*apiKey:\s*)?process\.env\.([A-Z]\w+)/g)) needed.add(m[1]!);
  // Prisma, and drizzle's or a helper's `env("X")`, `requireEnv("X")`.
  for (const m of code.matchAll(/\b(?:env|requireEnv|getEnv|mustEnv|requiredEnv|getRequiredEnv|assertEnv|checkEnv)\(\s*["'`]([A-Z][A-Z0-9_]+)["'`]\s*\)/g)) {
    seen.add(m[1]!);
    needed.add(m[1]!);
  }
  if (/\b(?:z|v|valibot|t|Type|yup|Joi|envsafe|str|url)\b/.test(code) && /env/i.test(code)) {
    for (const m of code.matchAll(/^[ \t]*["']?([A-Z][A-Z0-9_]{2,})["']?\s*:\s*((?:z|v|yup|Joi)\s*\.[\s\S]*?)(?=,\s*(?:\/\/[^\n]*)?\n|\n\s*\})/gm)) {
      const rule = m[2]!;
      seen.add(m[1]!);
      const kind = /url|uri/i.test(rule)
        ? "url"
        : /email/i.test(rule)
          ? "email"
          : /number|int\(|port/i.test(rule)
            ? "number"
            : /startsWith\(\s*["'`]([^"'`]+)/.exec(rule)?.[1];
      if (kind) kinds[m[1]!] = kind;
      const choice = /enum\(\s*\[\s*["'`]([^"'`]+)/.exec(rule)?.[1];
      if (choice) kinds[m[1]!] = `=${choice}`;
      if (!/\.optional\(|\.default\(|\.nullish\(|\.catch\(|boolean|optional\(/.test(rule)) needed.add(m[1]!);
    }
  }
  return { needed, seen, kinds };
}

const read = (file: string): string | null => {
  try {
    const text = readFileSync(file, "utf8");
    return text.length > MAX_BYTES ? null : text;
  } catch {
    return null;
  }
};

/**
 * @param dirs the app's folder, then those of the packages it uses: their code and env files count
 * @param around folders of which only the env files count: the top of its workspace
 */
export function readSettings(dirs: readonly string[], env: NodeJS.ProcessEnv = process.env, around: readonly string[] = []): AppSettings {
  const real: Record<string, string> = {};
  const example: Record<string, string> = {};
  const named = new Set<string>();
  for (const dir of [...dirs, ...around].reverse()) {
    for (const name of ENV_EXAMPLE_FILES) {
      for (const { key, value } of parseEnv(read(path.join(dir, name)) ?? "").entries) {
        named.add(key);
        if (value !== "" && !PLACEHOLDER_RE.test(value)) example[key] = value;
      }
    }
    for (const name of ENV_REAL_FILES)
      for (const [key, value] of Object.entries(parseEnv(read(path.join(dir, name)) ?? "").values))
        if (value !== "" && !PLACEHOLDER_RE.test(value)) real[key] = value;
  }
  const kinds: Record<string, string> = {};
  const needed = new Set<string>();
  const seen = new Set<string>();
  const firebase: Record<string, string> = {};
  const appwrite: AppSettings["appwrite"] = {};
  for (const file of codeFiles(dirs)) {
    const code = read(file);
    if (!code || !/env/i.test(code)) continue;
    const uses = readUses(code);
    for (const n of uses.needed) needed.add(n);
    for (const n of uses.seen) seen.add(n);
    Object.assign(kinds, uses.kinds);
    const about = /from\s+["'](?:\w+-)*appwrite["']/.test(code);
    for (const n of uses.seen) {
      const which = appwriteSetting(n, about);
      if (which) appwrite[n] = which;
    }
    // `firebase-admin`, which throws on a key that isn't one.
    if (/firebase-admin/.test(code))
      for (const n of uses.seen) {
        const which = /(PRIVATE_KEY(?!_ID)|EMAIL|PROJECT_?ID|SERVICE_ACCOUNT|CREDENTIALS?)/.exec(n)?.[1];
        if (!which) continue;
        firebase[n] ??= which;
        needed.add(n);
        const as = /PRIVATE/.test(which) ? "private-key" : /PROJECT/.test(which) ? "=stand-in" : /ACCOUNT|CRED/.test(which) ? "service-account" : null;
        if (as) kinds[n] ??= new RegExp(`${n}[^\\n]*base64`).test(code) ? `${as}-base64` : as;
      }
    if (/apiKey/.test(code) && /projectId/.test(code))
      for (const m of code.matchAll(
        /\b(apiKey|authDomain|databaseURL|projectId|storageBucket|messagingSenderId|appId|measurementId)["']?\s*:\s*(?:process\.env|import\.meta\.env|env)\.([A-Z]\w+)/g,
      )) {
        const [, which, name] = m as unknown as [string, string, string];
        firebase[name] = which;
        seen.add(name);
        needed.add(name);
        kinds[name] =
          `=${{ projectId: "stand-in", authDomain: "stand-in.firebaseapp.com", databaseURL: "https://stand-in.firebaseio.com", storageBucket: "stand-in.appspot.com" }[which] ?? `stand-in-${which}`}`;
      }
  }
  // Settings a package reads by itself, that the code never names.
  for (const dir of dirs) {
    const pack = read(path.join(dir, "package.json")) ?? "";
    for (const [name, ...keys] of READ_BY_PACKAGES)
      if (pack.includes(`"${name}"`)) for (const k of keys) if (!keys.some((x) => named.has(x) || x in real) || named.has(k)) needed.add(k);
  }
  const wanted = [...new Set([...needed, ...named])].filter(
    (n) =>
      /^[A-Z][A-Z0-9_]*$/.test(n) &&
      !(n in real) &&
      !env[n] &&
      !NOT_THE_APPS.test(n) &&
      (needed.has(n) || !LEAVE_UNSET.test(n)) &&
      (needed.has(n) || !EXTRA.test(n)),
  );
  return { needed: wanted.sort(), seen: [...seen], firebase, appwrite, real, example, kinds };
}

/** What the values are made from: kept per project, so a session signed with a stand-in secret outlives a restart. */
export interface StandInContext {
  /** The project's own random text. */
  salt: string;
  /** Where the app answers. */
  appUrl: string;
  /** The stand-in database, by what the setting asks for. */
  databaseUrl: string | null;
}
export const newSalt = (): string => randomBytes(24).toString("hex");

const DATABASE =
  /(?:DATABASE|POSTGRES|POSTGRESQL|MYSQL|MONGO(?:DB)?|SQLITE|DIRECT|NEON|(?:^|_)DB)(?:_\w+)*_?(?:URL|URI|DSN|UNPOOLED|CONNECTION(?:_STRING)?)(?:_\w+)?$|^(?:DATABASE|DB)_URL|^POSTGRES_(?:PRISMA_URL|URL)/;
export const isDatabaseSetting = (name: string): boolean => DATABASE.test(name);
const PIECE =
  /(?:^|_)(?:DB|DATABASE|MYSQL|MARIADB|POSTGRES(?:QL)?|PG|TYPEORM|MONGO(?:DB)?)_?(HOST(?:NAME)?|SERVER|PORT|USER(?:NAME)?|PASS(?:WORD)?|PWD|NAME|DATABASE|DB)$/;
/** An address told in pieces (`DB_HOST`, `MYSQL_USER`): which one this setting is. */
export function databasePiece(name: string): "host" | "port" | "username" | "password" | "pathname" | null {
  const word = isDatabaseSetting(name) ? undefined : PIECE.exec(name)?.[1];
  if (!word) return null;
  return /^(?:HOST|SERVER)/.test(word) ? "host" : word === "PORT" ? "port" : word.startsWith("USER") ? "username" : /^P/.test(word) ? "password" : "pathname";
}
/** What a database setting is given: the address, or its piece of it. */
export function databaseValue(name: string, address: string): string {
  const piece = databasePiece(name);
  if (!piece) return address;
  const at = new URL(address);
  return piece === "host" ? at.hostname : piece === "pathname" ? at.pathname.slice(1) : at[piece];
}
/** The app's own address, which it builds links and callbacks from. */
export const OWN_URL =
  /(?:APP|SITE|BASE|WEB|PUBLIC|NEXTAUTH|AUTH|HOST|FRONTEND|CLIENT|ORIGIN|SERVER|DEPLOY\w*|WEBSITE|HOME|ROOT|MARKETING)_?(?:URL|URI|ORIGIN)$|^(?:ORIGIN|URL|AUTH_URL|NEXTAUTH_URL)$/;

/** A value of the kind this setting holds, by its name and what the code checks. */
export function standInValue(name: string, c: StandInContext, kind?: string): string {
  const random = (size = 32, enc: "hex" | "base64" = "hex") => {
    let out = "";
    for (let i = 0; out.length < size; i++) out += createHash("sha256").update(`${c.salt}/${name}/${i}`).digest(enc).replace(/[^\w]/g, "");
    return out.slice(0, size);
  };
  // Put together here: nothing that looks like a key is written in the code.
  const prefixed = (...parts: string[]) => `${parts.join("_")}_${random(48)}`;
  if (kind?.startsWith("=")) return kind.slice(1);
  if (kind && /^(?:private-key|service-account)/.test(kind)) {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const text = kind.startsWith("private")
      ? privateKey
      : JSON.stringify({ type: "service_account", project_id: "stand-in", private_key: privateKey, client_email: "hello@example.com" });
    return kind.endsWith("base64") ? Buffer.from(text).toString("base64") : text;
  }
  if (isDatabaseSetting(name)) return c.databaseUrl ?? "postgresql://127.0.0.1:9/standin";
  if (/STRIPE/.test(name)) {
    if (/PRICE|PLAN/.test(name)) return `price_${random(16)}`;
    if (/PRODUCT/.test(name)) return `prod_${random(16)}`;
    if (/WEBHOOK/.test(name)) return prefixed("whsec");
    return prefixed(/PUBLI/.test(name) ? "pk" : "sk", "test");
  }
  if (/CLERK\w*PUBLISHABLE/.test(name)) return ["pk", "test", Buffer.from(`${CLERK_HOST}$`).toString("base64")].join("_");
  if (/CLERK\w*SECRET_KEY$/.test(name)) return prefixed("sk", "test");
  if (/SUPABASE\w*URL$/.test(name)) return `https://${random(20)}.supabase.co`;
  if (/SUPABASE\w*(?:KEY|SECRET)$/.test(name)) {
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const role = /SERVICE|SECRET/.test(name) ? "service_role" : "anon";
    return [part({ alg: "HS256", typ: "JWT" }), part({ role, iss: "supabase", iat: 1_700_000_000, exp: 4_000_000_000 }), random(43, "base64")].join(".");
  }
  if (/REDIS|KV_/.test(name) && /URL$/.test(name)) return /REST|UPSTASH/.test(name) ? "https://stand-in.upstash.io" : "redis://127.0.0.1:6379";
  if (/EMAIL|(?:^|_)(?:FROM|MAIL_TO|REPLY_TO)$/.test(name) || kind === "email") return "hello@example.com";
  if (OWN_URL.test(name)) return c.appUrl;
  if (/(?:_|^)PORT$/.test(name)) return "3999";
  if (/URL|URI|ENDPOINT|ISSUER/.test(name) || kind === "url") return "https://stand-in.invalid";
  if (/DOMAIN|HOST(?:NAME)?$/.test(name)) return "stand-in.invalid";
  if (/PATH(?:NAME)?$/.test(name)) return "/";
  if (/REGION$/.test(name)) return "us-east-1";
  // A code someone types.
  if (/PASS(?:KEY|CODE)$|(?:^|_)PIN$/.test(name)) return "123456";
  if (/(?:SITE|APP)_NAME$|TITLE$/.test(name)) return "Sample app";
  if (kind === "number" || /(?:LIMIT|TIMEOUT|(?:^|_)COUNT|SIZE|TTL|MAX|MIN|SECONDS|DAYS)(?:_|$)/.test(name)) return "10";
  if (kind && !["url", "email", "number"].includes(kind)) return `${kind}${random(32)}`;
  return random(32);
}
