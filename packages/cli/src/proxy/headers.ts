/**
 * Framing headers for the local proxy (#1448, zero-config install). See ./index.ts for the proxy.
 *
 * The canvas shows the customer's app in an iframe of the Inspa UI, and the proxy adds one script
 * to each page. An app (helmet, a Next `headers()` config, auth middleware) can refuse both:
 * `X-Frame-Options` and the CSP `frame-ancestors` directive stop the page from rendering in a frame,
 * and a strict `script-src` blocks the injected script. This module changes exactly those, and only
 * for the HTML documents the proxy injects into, in front of a dev server on this machine.
 *
 * ## What is changed, and nothing else
 * - `X-Frame-Options` is removed.
 * - In `Content-Security-Policy` and `Content-Security-Policy-Report-Only` (every header, every
 *   comma-separated policy in it):
 *   - `frame-ancestors` keeps applying, but its sources become the Inspa UI's exact origin
 *     (`http://localhost:<ui port> http://127.0.0.1:<ui port>`, `frameAncestorsFor`): only the canvas
 *     may frame the page. Before the proxy knows the UI's port (it starts first) the fallback is
 *     `FRAME_ANCESTORS`, pages served from this machine on any port, and still no web site.
 *   - The directive that governs `<script>` elements (`script-src-elem`, else `script-src`, else
 *     `default-src`) gets one source that allows the injected script and nothing else:
 *     `'nonce-<n>'` when the list already uses nonces or `'strict-dynamic'` (where a URL source would
 *     be ignored, and where adding a nonce cannot switch off `'unsafe-inline'`), else the URL of the proxy's reserved prefix (`http://127.0.0.1:<port>/__inspa/`),
 *     whose files are only ever the proxy's own. When the governing directive is `default-src`, a
 *     `script-src` copy of it gets the source, so no other resource type changes. A list that already
 *     allows the script (`'self'`, `*`, `http:`) is left as it is.
 *   - Every other directive is kept byte for byte.
 * - When `X-Frame-Options` was removed and no enforced policy has `frame-ancestors`, one
 *   `Content-Security-Policy: frame-ancestors ...` header is added, so the page is still not
 *   frameable by web sites.
 * - The nonce `<n>` is fresh and random for every response (`newNonce`, 128 bits) and only the
 *   injected tags carry it. A nonce the page uses is never copied into another policy (#1627 review):
 *   each policy (every header, every comma-joined policy, report-only and meta alike) is rewritten on
 *   its own, so it allows exactly what it allowed before plus the injected script.
 * - `<meta http-equiv="Content-Security-Policy">` in the page's `<head>`: the same script source is
 *   added to its script directive (`createMetaCspRewriter`). Its `frame-ancestors` is left alone:
 *   browsers ignore that directive in a meta tag.
 *
 * ## Why this is safe
 * The proxy listens on 127.0.0.1 only, and `adjustFramingHeaders` throws unless the dev server it
 * fronts is on a loopback address, so this never applies to a deployed site or a remote host. The
 * page's other protections (`connect-src`, `img-src`, `object-src`, `base-uri`, Trusted Types, ...)
 * are untouched, and the scripts the page could run are exactly the ones it ran before plus the
 * proxy's own files. `--keep-headers` (`ProxyOptions.keepHeaders`) passes every header unchanged.
 */
import { randomBytes } from "node:crypto";
import { Transform } from "node:stream";

export type HeaderMap = Record<string, string | string[]>;

/** Fallback `frame-ancestors` sources, until the proxy knows the Inspa UI's port: pages served from this machine. */
export const FRAME_ANCESTORS = "'self' http://localhost:* http://127.0.0.1:*";

const isPort = (n: number | undefined): n is number => !!n && Number.isInteger(n) && n > 0 && n < 65536;

/**
 * The `frame-ancestors` sources for a page: the Inspa UI's exact origin (both loopback spellings), and Home's, whose
 * tabs hold that UI (a page needs every frame above it allowed). Without the UI's port, the fallback.
 */
export function frameAncestorsFor(uiPort: number | undefined, homePort?: number): string {
  if (!isPort(uiPort)) return FRAME_ANCESTORS;
  return [uiPort, homePort]
    .filter(isPort)
    .map((port) => `http://localhost:${port} http://127.0.0.1:${port}`)
    .join(" ");
}

const LOOPBACK_V4 = /^127(?:\.\d{1,3}){3}$/;

/** Whether `target` (a URL) names a dev server on this machine. */
export function isLoopbackTarget(target: string): boolean {
  let host: string;
  try {
    host = new URL(target).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === "localhost" || host.endsWith(".localhost") || LOOPBACK_V4.test(host) || host === "[::1]" || host === "::1";
}

/** A random nonce for one response (128 bits, base64). */
export function newNonce(): string {
  return randomBytes(16).toString("base64");
}

/** What the injected script is allowed by: its nonce, and the URL source of the proxy's reserved prefix. */
export interface ScriptAllowance {
  nonce: string;
  /** e.g. `http://127.0.0.1:51234/__inspa/` */
  source: string;
}

/** A nonce as it may appear in an HTML attribute and a CSP source (base64 / base64url). */
const NONCE_VALUE = /^[A-Za-z0-9+/_=-]+$/;
const NONCE_SOURCE = /^'nonce-([^']+)'$/i;

interface Directive {
  name: string;
  sources: string[];
}

/** Split one policy into its directives; `raw` keeps each one's text so untouched ones are written back as they were. */
function parsePolicy(policy: string): { raw: string; directive: Directive | null }[] {
  return policy.split(";").map((raw) => {
    const tokens = raw.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) return { raw, directive: null };
    return { raw, directive: { name: tokens[0]!.toLowerCase(), sources: tokens.slice(1) } };
  });
}

const write = (d: Directive): string => [d.name, ...d.sources].join(" ");

/** The directive that decides whether a `<script>` element loads. */
function scriptDirective(parts: ReturnType<typeof parsePolicy>): Directive | null {
  for (const name of ["script-src-elem", "script-src", "default-src"]) {
    const found = parts.find((p) => p.directive?.name === name);
    if (found) return found.directive;
  }
  return null;
}

/** `sources` with what lets the injected script load, or the same array when it already can. */
function allowScript(sources: string[], allow: ScriptAllowance): string[] {
  const lower = sources.map((s) => s.toLowerCase());
  if (lower.includes(`'nonce-${allow.nonce.toLowerCase()}'`)) return sources;
  const kept = sources.filter((s) => s.toLowerCase() !== "'none'");
  const nonceBased = lower.includes("'strict-dynamic'") || sources.some((s) => NONCE_SOURCE.test(s));
  if (nonceBased) return [...kept, `'nonce-${allow.nonce}'`];
  if (lower.some((s) => s === "'self'" || s === "*" || s === "http:")) return sources;
  if (lower.includes(allow.source.toLowerCase())) return sources;
  return [...kept, allow.source];
}

export interface PolicyChange {
  policy: string;
  frameAncestors: boolean;
  scriptSrc: boolean;
}

/**
 * One policy with `frame-ancestors` set to `ancestors` (when `frame` and it has the directive)
 * and the injected script allowed. Every other directive is returned as written.
 */
export function rewritePolicy(policy: string, allow: ScriptAllowance, frame = true, ancestors: string = FRAME_ANCESTORS): PolicyChange {
  const parts = parsePolicy(policy);
  let frameAncestors = false;
  let scriptSrc = false;
  const target = scriptDirective(parts);
  let addScriptSrc: Directive | null = null;
  if (target) {
    const sources = allowScript(target.sources, allow);
    if (sources !== target.sources) {
      scriptSrc = true;
      if (target.name === "default-src") addScriptSrc = { name: "script-src", sources };
      else target.sources = sources;
    }
  }
  const out: string[] = [];
  for (const part of parts) {
    const d = part.directive;
    if (d && frame && d.name === "frame-ancestors") {
      const next = `frame-ancestors ${ancestors}`;
      if (write(d) !== next) frameAncestors = true;
      out.push(lead(part.raw) + next);
    } else if (d && scriptSrc && d === target && !addScriptSrc) {
      out.push(lead(part.raw) + write(d));
    } else {
      out.push(part.raw);
    }
  }
  if (addScriptSrc) {
    const tail = out.length && out[out.length - 1]!.trim() === "" ? out.pop() : undefined;
    out.push(" " + write(addScriptSrc));
    if (tail !== undefined) out.push(tail);
  }
  return { policy: out.join(";"), frameAncestors, scriptSrc };
}

const lead = (raw: string): string => /^\s*/.exec(raw)![0];

function values(map: HeaderMap, lower: string): { name: string; values: string[] }[] {
  return Object.keys(map)
    .filter((name) => name.toLowerCase() === lower)
    .map((name) => ({ name, values: ([] as string[]).concat(map[name]!) }));
}

/** Header values split into their comma-separated policies (a comma never appears inside a CSP source). */
const policies = (value: string): string[] => value.split(",");

export interface FramingResult {
  /** The nonce the injected tags must carry. */
  nonce: string;
  /** What was changed, for the one line the CLI prints (e.g. `X-Frame-Options removed`). */
  changes: string[];
}

export interface FramingContext {
  /** The dev server the page came from. Anything but a loopback address throws. */
  target: string;
  /** `host:port` the injected script is loaded from (the proxy's). */
  proxyHost: string;
  /** Source of the per-response nonce (default `newNonce`). Tests pass a fixed one. */
  nonce?: () => string;
  /** The `frame-ancestors` sources (`frameAncestorsFor(uiPort)`); default the fallback `FRAME_ANCESTORS`. */
  frameAncestors?: string;
}

/**
 * Change `headers` (one HTML document's response headers, as the proxy relays them) in place so
 * the page can be framed by the Inspa UI and run the injected script. See the module comment.
 */
export function adjustFramingHeaders(headers: HeaderMap, context: FramingContext): FramingResult {
  if (!isLoopbackTarget(context.target)) {
    throw new Error(`Inspa proxy: framing headers are only changed for a dev server on this machine (got ${context.target}).`);
  }
  const changes = new Set<string>();
  const csp = values(headers, "content-security-policy");
  const report = values(headers, "content-security-policy-report-only");

  // A fresh nonce, carried only by the injected tags. Never one of the page's: copied into another policy it would let the page's scripts through there.
  const nonce = (context.nonce ?? newNonce)();
  const ancestors = context.frameAncestors ?? FRAME_ANCESTORS;
  const allow: ScriptAllowance = { nonce, source: `http://${context.proxyHost}/__inspa/` };

  let framedByPolicy = false;
  for (const [group, label] of [
    [csp, "Content-Security-Policy"],
    [report, "Content-Security-Policy-Report-Only"],
  ] as const) {
    for (const { name, values: vs } of group) {
      const next = vs.map((v) =>
        policies(v)
          .map((p) => {
            if (group === csp && parsePolicy(p).some((part) => part.directive?.name === "frame-ancestors")) framedByPolicy = true;
            const r = rewritePolicy(p, allow, true, ancestors);
            if (r.frameAncestors) changes.add(`${label} frame-ancestors limited to the Inspa canvas`);
            if (r.scriptSrc) changes.add(`${label} script-src allows the Inspa script`);
            return r.policy;
          })
          .join(","),
      );
      headers[name] = next.length === 1 ? next[0]! : next;
    }
  }

  const xfo = values(headers, "x-frame-options");
  if (xfo.length) {
    for (const { name } of xfo) delete headers[name];
    changes.add("X-Frame-Options removed");
    if (!framedByPolicy) {
      // Keep the page out of web sites' frames: only this machine's pages may frame it.
      const extra = `frame-ancestors ${ancestors}`;
      const existing = csp[0];
      if (existing) headers[existing.name] = [...([] as string[]).concat(headers[existing.name]!), extra];
      else headers["content-security-policy"] = extra;
    }
  }
  return { nonce, changes: [...changes] };
}

/** `tag` (one or more `<script ...>` tags) with `nonce="<nonce>"` on each. */
export function withNonce(tag: string, nonce: string): string {
  if (!NONCE_VALUE.test(nonce)) return tag;
  return tag.replace(/<script(?=[\s>])/gi, `<script nonce="${nonce}"`);
}

const META = /<meta\b[^>]*>/gi;
const HTTP_EQUIV = /\bhttp-equiv\s*=\s*(?:"\s*content-security-policy\s*"|'\s*content-security-policy\s*'|content-security-policy(?=[\s/>]))/i;
const CONTENT = /(\bcontent\s*=\s*)("([^"]*)"|'([^']*)')/i;

const decode = (s: string): string =>
  s.replace(/&(quot|#34|#x22|apos|#39|#x27|amp|#38|#x26);/gi, (_m, e: string) => {
    const k = e.toLowerCase();
    return k === "quot" || k === "#34" || k === "#x22" ? '"' : k === "amp" || k === "#38" || k === "#x26" ? "&" : "'";
  });
const encode = (s: string): string => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/**
 * `html` (a latin1 view of a stretch of the page) with the injected script allowed in every
 * `<meta http-equiv="Content-Security-Policy">` tag. Other tags and bytes are unchanged.
 */
export function rewriteMetaCsp(html: string, allow: ScriptAllowance): { html: string; changed: boolean } {
  let changed = false;
  const out = html.replace(META, (tag) => {
    if (!HTTP_EQUIV.test(tag)) return tag;
    const m = CONTENT.exec(tag);
    if (!m) return tag;
    const value = decode(m[3] ?? m[4] ?? "");
    const next = policies(value)
      .map((p) => rewritePolicy(p, allow, false))
      .reduce(
        (acc, r) => {
          acc.list.push(r.policy);
          acc.any ||= r.scriptSrc;
          return acc;
        },
        { list: [] as string[], any: false },
      );
    if (!next.any) return tag;
    changed = true;
    return tag.slice(0, m.index) + `${m[1]}"${encode(next.list.join(","))}"` + tag.slice(m.index + m[0].length);
  });
  return { html: out, changed };
}

/** Most bytes of the page searched for meta tags: past this, or past `</head>` / `<body`, bytes pass untouched. */
export const MAX_META_BYTES = 64 * 1024;
const HEAD_END = /<\/head\s*>|<body[\s>]/i;

/**
 * A Transform over one HTML document that applies `rewriteMetaCsp` to its `<head>` (up to
 * `MAX_META_BYTES`). A tag split across chunks is held until its `>` arrives. `onChange` is called
 * once if a meta tag was changed.
 */
export function createMetaCspRewriter(allow: ScriptAllowance, onChange?: () => void): Transform {
  let pending = "";
  let seen = 0;
  let done = false;
  let reported = false;
  const emit = (stream: Transform, text: string): void => {
    if (!text) return;
    const r = rewriteMetaCsp(text, allow);
    if (r.changed && !reported) {
      reported = true;
      onChange?.();
    }
    stream.push(Buffer.from(r.html, "latin1"));
  };
  return new Transform({
    transform(chunk: Buffer, _enc, callback) {
      if (done) {
        callback(null, chunk);
        return;
      }
      const text = pending + chunk.toString("latin1");
      seen += chunk.length;
      pending = "";
      const end = HEAD_END.exec(text);
      if (end || seen > MAX_META_BYTES) {
        done = true;
        const cut = end ? end.index : text.length;
        emit(this, text.slice(0, cut));
        if (cut < text.length) this.push(Buffer.from(text.slice(cut), "latin1"));
        callback();
        return;
      }
      // Hold an unfinished tag (a `<` with no `>` after it) for the next chunk.
      const open = text.lastIndexOf("<");
      const split = open !== -1 && text.indexOf(">", open) === -1 ? open : text.length;
      emit(this, text.slice(0, split));
      pending = text.slice(split);
      callback();
    },
    flush(callback) {
      if (!done) emit(this, pending);
      callback();
    },
  });
}
