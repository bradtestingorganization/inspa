/**
 * Fixtures (#242, master doc › PANEL-Actions › P0-1 "Run without a local backend"): the app's API responses,
 * recorded as HAR (by the proxy, or exported from Chrome DevTools against staging) and kept as small JSON
 * records in the committed design workspace (`inspa/fixtures/<name>.json`), so the canvas can answer the
 * app's API calls when no backend is running.
 *
 * Pure: no file system, no network. The proxy (`packages/cli/src/proxy/fixtures.ts`) reads and writes the files.
 *
 * The shapes mirror `FixtureSchema` / `FixturesFileSchema` in `@inspa/protocol` (core does not depend on
 * protocol yet; `packages/core/src/fixtures.test.ts` keeps the field list in step).
 *
 * What a fixture keeps, and what it never keeps:
 * - Only same-origin API responses: JSON (any `json` media type), or a text answer to an XHR / fetch. Never an
 *   HTML page, a script, a stylesheet, an image, a font or media.
 * - One header: `content-type`. Cookies, `authorization`, `set-cookie` and every other header are dropped.
 * - Body values that look like credentials (a JWT, a `Bearer` value, a provider key prefix, a long mixed-case
 *   token, or any string under a key such as `token`, `secret` or `password`) become `REDACTED`.
 * - One fixture per method + path + sorted query; the last response recorded wins.
 */

export const FIXTURE_MODES = ["off", "record", "replay", "fallback"] as const;
/**
 * `off`: plain proxy. `record`: API responses passing through are written as fixtures. `replay`: a request a
 * fixture matches is answered from it without touching the target. `fallback`: the target first; a fixture
 * answers when the target cannot be reached or answers 5xx.
 */
export type FixtureMode = (typeof FIXTURE_MODES)[number];

export const FIXTURES_FILE_VERSION = 1;
/** The fixtures folder inside the project, beside `inspa/canvas.json` and `inspa/drafts/`. */
export const FIXTURES_DIR = "inspa/fixtures";
/** What a redacted value becomes. */
export const REDACTED = "[redacted by inspa]";

export interface Fixture {
  /** Upper case, as sent: `GET`, `POST`. */
  method: string;
  /** The path plus its query with parameters sorted by name (`/api/invoices?page=2&q=x`). Matched exactly. */
  urlPattern: string;
  status: number;
  /** Only `content-type`. */
  headers: { "content-type"?: string };
  /** The parsed JSON for a JSON media type, else the text. */
  body: unknown;
  /** RFC 3339. */
  recordedAt: string;
  /** Where it came from: the origin it was recorded against, or `har:<file name>` for an import. */
  from: string;
}

export interface FixturesFile {
  version: typeof FIXTURES_FILE_VERSION;
  name: string;
  fixtures: Fixture[];
}

/** The parts of a HAR 1.2 file this reads (Chrome DevTools adds `_resourceType`). */
export interface HarEntry {
  startedDateTime?: string;
  _resourceType?: string;
  request: { method: string; url: string };
  response: {
    status: number;
    headers?: { name: string; value: string }[];
    content?: { mimeType?: string; text?: string; encoding?: string };
  };
}
export interface Har {
  log: { entries: HarEntry[]; pages?: unknown[] };
}

export interface HarToFixturesOptions {
  /** The app's origin: only its requests are kept. Default: the first HTML document's origin in the HAR, else the first entry's. */
  origin?: string;
  /** `from` on every fixture. Default: the origin. */
  from?: string;
  /** `recordedAt` when an entry has no `startedDateTime`. Default: now. */
  now?: () => Date;
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** A fixtures file name (`inspa/fixtures/<name>.json`): lower case letters, digits, `-` and `_`. */
export function isFixturesName(name: string): boolean {
  return NAME_RE.test(name);
}

const DROPPED_RESOURCE_TYPES = new Set(["document", "script", "stylesheet", "image", "font", "media", "manifest", "websocket", "texttrack", "eventsource", "ping", "preflight"]);
const API_RESOURCE_TYPES = new Set(["xhr", "fetch"]);

function mediaType(contentType: string | undefined): string {
  return (contentType ?? "").split(";")[0]!.trim().toLowerCase();
}

export function isJsonMediaType(contentType: string | undefined): boolean {
  const type = mediaType(contentType);
  return type === "application/json" || type === "text/json" || type.endsWith("+json");
}

/**
 * Whether a response with this content type (and, from a HAR, resource type) is an API answer worth keeping:
 * JSON, or a text answer to an XHR / fetch. Never HTML, scripts, styles, images, fonts or media.
 */
export function isFixtureCandidate(contentType: string | undefined, resourceType?: string): boolean {
  const kind = resourceType?.toLowerCase();
  if (kind && DROPPED_RESOURCE_TYPES.has(kind)) return false;
  const type = mediaType(contentType);
  if (isJsonMediaType(type)) return true;
  if (!kind || !API_RESOURCE_TYPES.has(kind)) return false;
  if (type === "" || type === "text/html" || type === "text/css" || type === "application/xhtml+xml") return false;
  if (/javascript|ecmascript|wasm/.test(type)) return false;
  if (/^(image|font|audio|video)\//.test(type)) return false;
  return type.startsWith("text/") || type === "application/xml";
}

/** `/path?b=2&a=1` (or a full URL) → `/path?a=1&b=2`; the hash is dropped. Null for a URL that will not parse. */
export function fixtureUrlKey(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url, "http://fixture.invalid");
  } catch {
    return null;
  }
  const params = [...parsed.searchParams.entries()].sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : "";
  return `${parsed.pathname}${query}`;
}

function fixtureKey(method: string, urlPattern: string): string {
  return `${method.toUpperCase()} ${urlPattern}`;
}

/** Keys whose string values are always credentials. */
const SECRET_KEY_RE = /^(?:.*[_-])?(?:token|secret|password|passwd|pwd|api[_-]?key|apikey|auth|authorization|cookie|session[_-]?id|sessionid|private[_-]?key|client[_-]?secret|credentials?)$|(?:access|refresh|id|csrf|xsrf|bearer)[_-]?token/i;
/** Values shaped like credentials, whatever their key. */
const TOKEN_VALUE_RES: RegExp[] = [
  // JWT: three base64url parts, the first a JSON header (`{"` → `eyJ`).
  /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/,
  /^Bearer\s+\S{8,}$/i,
  /^Basic\s+[A-Za-z0-9+/=]{8,}$/i,
  // Provider key prefixes (Stripe, GitHub, Slack, OpenAI/Anthropic-style, AWS, Google).
  /^(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_]{8,}$/,
  /^whsec_[A-Za-z0-9_]{8,}$/,
  /^(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}$/,
  /^github_pat_[A-Za-z0-9_]{20,}$/,
  /^xox[abprs]-[A-Za-z0-9-]{10,}$/,
  /^sk-[A-Za-z0-9_-]{20,}$/,
  /^AKIA[0-9A-Z]{16}$/,
  /^AIza[0-9A-Za-z_-]{30,}$/,
];

/**
 * A long run of token characters with upper case, lower case and digits mixed: how API keys and session
 * tokens look. UUIDs and hex ids (one case) and ordinary words are left alone.
 */
function looksLikeOpaqueToken(value: string): boolean {
  if (value.length < 32 || value.length > 4096) return false;
  if (!/^[A-Za-z0-9_\-+/=.]+$/.test(value)) return false;
  return /[a-z]/.test(value) && /[A-Z]/.test(value) && /[0-9]/.test(value);
}

export function isTokenShaped(value: string): boolean {
  const v = value.trim();
  return TOKEN_VALUE_RES.some((re) => re.test(v)) || looksLikeOpaqueToken(v);
}

/** The body with every credential-shaped value (and every string under a secret-named key) replaced by `REDACTED`. */
export function redactBody(value: unknown, key?: string): unknown {
  if (typeof value === "string") {
    if (key !== undefined && SECRET_KEY_RE.test(key) && value !== "") return REDACTED;
    return isTokenShaped(value) ? REDACTED : value;
  }
  if (Array.isArray(value)) return value.map((item) => redactBody(item, key));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactBody(v, k);
    return out;
  }
  return value;
}

/** Redact credential-shaped words inside a plain-text body. */
function redactText(text: string): string {
  return text.replace(/(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}|[A-Za-z0-9_\-+/=.]{20,}/g, (word) => (isTokenShaped(word) ? REDACTED : word));
}

function headerValue(headers: { name: string; value: string }[] | undefined, name: string): string | undefined {
  return headers?.find((h) => h.name.toLowerCase() === name)?.value;
}

function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

function defaultOrigin(entries: HarEntry[]): string | null {
  const page = entries.find((e) => e._resourceType === "document" || mediaType(e.response.content?.mimeType ?? headerValue(e.response.headers, "content-type")) === "text/html");
  return originOf((page ?? entries[0])?.request.url ?? "");
}

function decodeText(content: NonNullable<HarEntry["response"]["content"]>): string {
  const text = content.text ?? "";
  if (content.encoding === "base64") {
    try {
      return new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
    } catch {
      return "";
    }
  }
  return text;
}

/**
 * One response as a fixture, or null when it is not one to keep. `contentType` and `text` are the response's
 * own (decoded) values. Used by `harToFixtures` and by the proxy's recorder.
 */
export function responseToFixture(input: { method: string; url: string; status: number; contentType?: string; resourceType?: string; text: string; recordedAt: string; from: string }): Fixture | null {
  if (input.status < 200 || input.status === 204 || input.status === 304) return null;
  if (!isFixtureCandidate(input.contentType, input.resourceType)) return null;
  const urlPattern = fixtureUrlKey(input.url);
  if (urlPattern === null || urlPattern.startsWith("/__inspa/")) return null;
  let body: unknown;
  if (isJsonMediaType(input.contentType)) {
    try {
      body = redactBody(JSON.parse(input.text));
    } catch {
      body = redactText(input.text);
    }
  } else {
    body = redactText(input.text);
  }
  const headers: Fixture["headers"] = input.contentType ? { "content-type": input.contentType } : {};
  return { method: input.method.toUpperCase(), urlPattern, status: input.status, headers, body, recordedAt: input.recordedAt, from: input.from };
}

/**
 * The API responses of a HAR file as fixtures: same-origin JSON / XHR / fetch answers only, `content-type` the
 * only header, credentials redacted, one per method + path + sorted query (the last one recorded wins), in the
 * order first seen.
 */
export function harToFixtures(har: Har, options: HarToFixturesOptions = {}): Fixture[] {
  const entries = Array.isArray(har?.log?.entries) ? har.log.entries : [];
  const origin = options.origin ? originOf(options.origin) : defaultOrigin(entries);
  if (origin === null) return [];
  const from = options.from ?? origin;
  const now = options.now ?? (() => new Date());
  const byKey = new Map<string, Fixture>();
  for (const entry of entries) {
    if (!entry?.request || !entry.response) continue;
    if (originOf(entry.request.url) !== origin) continue;
    const content = entry.response.content ?? {};
    const contentType = headerValue(entry.response.headers, "content-type") ?? content.mimeType;
    const started = entry.startedDateTime && !Number.isNaN(Date.parse(entry.startedDateTime)) ? new Date(entry.startedDateTime).toISOString() : now().toISOString();
    const fixture = responseToFixture({
      method: entry.request.method,
      url: entry.request.url,
      status: entry.response.status,
      contentType,
      resourceType: entry._resourceType,
      text: decodeText(content),
      recordedAt: started,
      from,
    });
    if (!fixture) continue;
    // A later duplicate replaces the earlier one and keeps its place in the order.
    byKey.set(fixtureKey(fixture.method, fixture.urlPattern), fixture);
  }
  return [...byKey.values()];
}

/** `existing` with `added` laid over it: a fixture in `added` replaces the one with its method and URL. */
export function mergeFixtures(existing: readonly Fixture[], added: readonly Fixture[]): Fixture[] {
  const byKey = new Map<string, Fixture>();
  for (const f of existing) byKey.set(fixtureKey(f.method, f.urlPattern), f);
  for (const f of added) byKey.set(fixtureKey(f.method, f.urlPattern), f);
  return [...byKey.values()];
}

/** The fixture for a request (`url`: its path and query, or a full URL), or undefined. A `HEAD` matches a `GET` fixture. */
export function matchFixture(fixtures: readonly Fixture[], req: { method: string; url: string }): Fixture | undefined {
  const key = fixtureUrlKey(req.url);
  if (key === null) return undefined;
  const method = req.method.toUpperCase();
  const find = (m: string) => fixtures.find((f) => f.method === m && f.urlPattern === key);
  return find(method) ?? (method === "HEAD" ? find("GET") : undefined);
}

/** The bytes a fixture answers with: JSON text for a JSON media type (or a non-string body), else the text. */
export function fixtureBodyText(fixture: Fixture): string {
  if (typeof fixture.body === "string" && !isJsonMediaType(fixture.headers["content-type"])) return fixture.body;
  return JSON.stringify(fixture.body);
}

/** A fixtures file's text: two-space JSON with a final newline, so it diffs well in git. */
export function serializeFixturesFile(name: string, fixtures: readonly Fixture[]): string {
  const file: FixturesFile = { version: FIXTURES_FILE_VERSION, name, fixtures: [...fixtures] };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The fixtures in a file's text, or null when the text is not a fixtures file (the proxy then refuses to overwrite it). */
export function parseFixturesFile(text: string): Fixture[] | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || !Array.isArray((data as FixturesFile).fixtures)) return null;
  return (data as FixturesFile).fixtures.filter(
    (f): f is Fixture => !!f && typeof f === "object" && typeof f.method === "string" && typeof f.urlPattern === "string" && Number.isInteger(f.status),
  );
}
