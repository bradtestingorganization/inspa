/**
 * Link context fetch (#1216, master doc › PM-Specs-DX › DX-5): a link pasted into Home's Add context is fetched once by
 * the daemon and turned into a readable excerpt, so a run that reads `inspa/context/` gets the page, not only its address.
 *
 * Limits: http and https only, {@link LINK_FETCH_TIMEOUT_MS} for the whole fetch, {@link LINK_FETCH_MAX_BYTES} of body,
 * {@link LINK_FETCH_MAX_REDIRECTS} redirects (each hop is checked again), text pages only. Private, loopback and
 * link-local addresses are refused unless the caller names the host in `allowHosts` (tests pass their fixture server;
 * the daemon reads `INSPA_CONTEXT_FETCH_ALLOW`), in every IPv6 spelling, and the connection is pinned to the addresses
 * that were checked (#1750). Every failure is a value, never a throw: the link is still kept.
 */
import { lookup } from "node:dns/promises";
import { type IncomingMessage, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { pipeline, type Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

export const LINK_FETCH_TIMEOUT_MS = 8000;
export const LINK_FETCH_MAX_BYTES = 2 * 1024 * 1024;
export const LINK_FETCH_MAX_REDIRECTS = 3;
/** Longest excerpt kept in the `.link.md`, in characters. */
export const LINK_EXCERPT_MAX = 20_000;

export type LinkFetchFailure = "invalid" | "blocked" | "timeout" | "status" | "not-text" | "redirects" | "error";

export type LinkPage = { ok: true; title: string; text: string; fetchedAt: string } | { ok: false; reason: LinkFetchFailure };

export interface LinkFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** `host:port` (as `URL.host` spells it) that may be fetched although it is private or loopback. */
  allowHosts?: readonly string[];
  /** Resolves host names (tests pass a stub; the daemon uses `dns.lookup`). Each hop is resolved once and the request
   * connects only to the addresses that passed the check (#1750). */
  lookup?: LinkLookup;
}

/** The daemon's allow list: `INSPA_CONTEXT_FETCH_ALLOW=127.0.0.1:4321,localhost:4321` (tests only). */
export function allowHostsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.INSPA_CONTEXT_FETCH_ALLOW ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function v4Private(ip: string): boolean {
  const [a = 0, b = 0] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

/** An IPv6 address as its eight 16-bit groups, or null when it isn't one (`::`, a trailing dotted quad and a `%zone` are understood). */
export function parseIPv6(ip: string): number[] | null {
  const s = ip.replace(/%.*$/, "").toLowerCase();
  if (isIP(s) !== 6) return null;
  let head = s;
  const tail: number[] = [];
  const quad = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(head);
  if (quad) {
    const [a, b, c, d] = quad.slice(1).map(Number) as [number, number, number, number];
    tail.push((a << 8) | b, (c << 8) | d);
    head = head.slice(0, quad.index);
    if (head.endsWith(":") && !head.endsWith("::")) head = head.slice(0, -1);
  }
  const groups = (part: string) => (part ? part.split(":").map((g) => parseInt(g, 16)) : []);
  const gap = head.indexOf("::");
  const left = groups(gap < 0 ? head : head.slice(0, gap));
  const right = gap < 0 ? [] : groups(head.slice(gap + 2));
  const fill = 8 - left.length - right.length - tail.length;
  if (fill < 0 || (gap < 0 && fill !== 0)) return null;
  const out = [...left, ...new Array<number>(fill).fill(0), ...right, ...tail];
  return out.length === 8 && out.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? out : null;
}

const v4Of = (hi: number, lo: number) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

/** #1750: every IPv6 range that is local or reserved, or that carries an IPv4 address we must check instead. */
function v6Private(g: number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const zero = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zero(8)) return true; // :: unspecified
  if (zero(7) && g7 === 1) return true; // ::1 loopback
  if (zero(5) && g5 === 0xffff) return v4Private(v4Of(g6, g7)); // ::ffff:a.b.c.d mapped
  if (zero(4) && g4 === 0xffff && g5 === 0) return v4Private(v4Of(g6, g7)); // ::ffff:0:a.b.c.d translated
  if (zero(6)) return v4Private(v4Of(g6, g7)); // ::a.b.c.d compatible (deprecated)
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return v4Private(v4Of(g6, g7)); // NAT64 64:ff9b::/96
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return true; // local-use NAT64 64:ff9b:1::/48
  if (g0 === 0x2002) return v4Private(v4Of(g1, g2)); // 6to4 2002:a.b.c.d::/48
  if (g0 === 0x2001 && g1 === 0) return true; // Teredo 2001::/32: deprecated, embeds a (obfuscated) v4 client
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard-only 100::/64
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // link-local fe80::/10, site-local fec0::/10
  return (g0 & 0xff00) === 0xff00; // multicast ff00::/8
}

/**
 * Loopback, private, link-local, unique-local, unspecified, multicast and reserved addresses, including a private IPv4
 * address carried inside IPv6 (mapped, translated, compatible, NAT64, 6to4) in any spelling, hex groups as `URL`
 * normalises them too. Anything that isn't an IP address counts as private.
 */
export function isPrivateAddress(ip: string): boolean {
  const s = ip.replace(/^\[|\]$/g, "");
  if (isIP(s) === 4) return v4Private(s);
  const g = parseIPv6(s);
  return g ? v6Private(g) : true;
}

type Resolved = { address: string; family: 4 | 6 };
/** Resolves a host name to every address it has: `dns.lookup` unless a test passes its own. */
export type LinkLookup = (hostname: string) => Promise<readonly Resolved[]>;

const systemLookup: LinkLookup = async (hostname) =>
  (await lookup(hostname, { all: true })).map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));

/**
 * The addresses this hop may connect to, or null when it is refused. #1750: the name is resolved once, here, and the
 * request connects only to these addresses, so a short-TTL name can't answer public on the check and private on the
 * connect (DNS rebinding).
 */
async function resolveHop(u: URL, allow: readonly string[], resolve: LinkLookup): Promise<Resolved[] | null> {
  const allowed = allow.includes(u.host.toLowerCase());
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(host);
  if (literal) return allowed || !isPrivateAddress(host) ? [{ address: host, family: literal === 6 ? 6 : 4 }] : null;
  if (!allowed && (host === "localhost" || host.endsWith(".localhost"))) return null;
  const addrs = [...(await resolve(host))].filter((a) => isIP(a.address));
  if (!addrs.length) return null;
  return allowed || !addrs.some((a) => isPrivateAddress(a.address)) ? addrs : null;
}

type PinnedLookup = (
  hostname: string,
  options: { all?: boolean },
  cb: (err: NodeJS.ErrnoException | null, address: string | { address: string; family: number }[], family?: number) => void,
) => void;

/** A `lookup` for `net.connect` that answers only the addresses already checked, never the resolver. */
function pinnedLookup(addrs: readonly Resolved[]): PinnedLookup {
  return (_hostname, options, cb) => {
    if (options?.all)
      cb(
        null,
        addrs.map((a) => ({ address: a.address, family: a.family })),
      );
    else cb(null, addrs[0]!.address, addrs[0]!.family);
  };
}

/** One GET to `u`, connecting only to `addrs`; the name stays in the Host header and TLS SNI. */
function requestPinned(u: URL, addrs: readonly Resolved[], signal: AbortSignal): Promise<IncomingMessage> {
  const get = u.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = get(
      u,
      {
        method: "GET",
        agent: false,
        signal,
        lookup: pinnedLookup(addrs) as never,
        headers: { accept: "text/html, text/plain;q=0.9", "accept-encoding": "identity", "user-agent": "inspa-context-fetch" },
      },
      resolve,
    );
    req.on("error", reject);
    req.end();
  });
}

/** `pipeline` (not `.pipe`) so an abort or error on the response destroys the decoder and ends the read (#1750). */
const noop = () => undefined;

/** Reads at most `max` bytes of the body (decoded if the server compressed it anyway), then drops the connection. */
async function readCapped(res: IncomingMessage, max: number): Promise<string> {
  const enc = String(res.headers["content-encoding"] ?? "")
    .toLowerCase()
    .trim();
  const body: Readable =
    enc === "gzip" || enc === "x-gzip"
      ? pipeline(res, createGunzip(), noop)
      : enc === "deflate"
        ? pipeline(res, createInflate(), noop)
        : enc === "br"
          ? pipeline(res, createBrotliDecompress(), noop)
          : res;
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of body as AsyncIterable<Buffer>) {
      const room = max - size;
      chunks.push(chunk.byteLength > room ? chunk.subarray(0, room) : chunk);
      size += Math.min(chunk.byteLength, room);
      if (size >= max) break;
    }
  } finally {
    res.destroy();
    if (body !== res) body.destroy();
  }
  return Buffer.concat(chunks).toString("utf8");
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const oneLine = (s: string) =>
  decodeEntities(s.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

/** Title and main text of an HTML page: scripts, styles and navigation stripped, one paragraph per line. */
export function extractReadable(html: string): { title: string; text: string } {
  const title =
    oneLine(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "") ||
    oneLine(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i.exec(html)?.[1] ?? "") ||
    oneLine(/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? "");
  let body = html.replace(/<!--[\s\S]*?-->/g, " ");
  for (const tag of ["script", "style", "noscript", "template", "svg", "nav", "header", "footer", "aside", "form", "iframe", "head"]) {
    body = body.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}\\s*>`, "gi"), " ");
  }
  const main = /<main\b[^>]*>([\s\S]*?)<\/main\s*>/i.exec(body)?.[1] ?? /<article\b[^>]*>([\s\S]*?)<\/article\s*>/i.exec(body)?.[1];
  if (main) body = main;
  const text = decodeEntities(
    body
      .replace(/<(br|hr)\b[^>]*>/gi, "\n")
      .replace(/<\/?(p|div|section|li|ul|ol|h[1-6]|tr|table|blockquote|pre|dd|dt|figure|figcaption)\b[^>]*>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  )
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return { title, text };
}

/** Caps an excerpt at {@link LINK_EXCERPT_MAX} characters, on a line break when one is near. */
export function capExcerpt(text: string, max = LINK_EXCERPT_MAX): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const nl = cut.lastIndexOf("\n");
  return `${nl > max * 0.8 ? cut.slice(0, nl) : cut}\n…`;
}

/** Fetches one link once and answers its readable title and excerpt, or why it couldn't be read. */
export async function fetchLinkPage(url: string, opts: LinkFetchOptions = {}): Promise<LinkPage> {
  const allow = (opts.allowHosts ?? []).map((h) => h.toLowerCase());
  const max = opts.maxBytes ?? LINK_FETCH_MAX_BYTES;
  const resolve = opts.lookup ?? systemLookup;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? LINK_FETCH_TIMEOUT_MS);
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  try {
    for (let hop = 0; ; hop++) {
      if (current.protocol !== "http:" && current.protocol !== "https:") return { ok: false, reason: "invalid" };
      if (current.username || current.password) return { ok: false, reason: "invalid" };
      const addrs = await resolveHop(current, allow, resolve);
      if (!addrs) return { ok: false, reason: "blocked" };
      const res = await requestPinned(current, addrs, signal);
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location) {
        res.destroy();
        if (hop >= (opts.maxRedirects ?? LINK_FETCH_MAX_REDIRECTS)) return { ok: false, reason: "redirects" };
        current = new URL(location, current);
        continue;
      }
      if (status < 200 || status >= 300) {
        res.destroy();
        return { ok: false, reason: "status" };
      }
      const type = String(res.headers["content-type"] ?? "").toLowerCase();
      const html = type.includes("text/html") || type.includes("application/xhtml");
      if (!html && !type.startsWith("text/plain") && !type.startsWith("text/markdown")) {
        res.destroy();
        return { ok: false, reason: "not-text" };
      }
      const body = await readCapped(res, max);
      const page = html ? extractReadable(body) : { title: "", text: body.replace(/\r\n?/g, "\n").trim() };
      return { ok: true, title: page.title.slice(0, 200), text: capExcerpt(page.text), fetchedAt: new Date().toISOString() };
    }
  } catch (e) {
    if (signal.aborted) return { ok: false, reason: "timeout" };
    const name = e instanceof Error ? e.name : "";
    return { ok: false, reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "error" };
  }
}
