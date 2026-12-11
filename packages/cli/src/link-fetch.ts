/**
 * Link context fetch (#1216, master doc › PM-Specs-DX › DX-5): a link pasted into Home's Add context is fetched once by
 * the daemon and turned into a readable excerpt, so a run that reads `inspa/context/` gets the page, not only its address.
 *
 * Limits: http and https only, {@link LINK_FETCH_TIMEOUT_MS} for the whole fetch, {@link LINK_FETCH_MAX_BYTES} of body,
 * {@link LINK_FETCH_MAX_REDIRECTS} redirects (each hop is checked again), text pages only. Private, loopback and
 * link-local addresses are refused unless the caller names the host in `allowHosts` (tests pass their fixture server;
 * the daemon reads `INSPA_CONTEXT_FETCH_ALLOW`). Every failure is a value, never a throw: the link is still kept.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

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

/** Loopback, private, link-local, unique-local, unspecified and multicast addresses. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return v4Private(ip);
  if (v !== 6) return true;
  const s = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return v4Private(mapped[1]!);
  return s === "::" || s === "::1" || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s);
}

async function hostAllowed(u: URL, allow: readonly string[]): Promise<boolean> {
  if (allow.includes(u.host.toLowerCase())) return true;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return !isPrivateAddress(host);
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  const addrs = await lookup(host, { all: true });
  return addrs.length > 0 && !addrs.some((a) => isPrivateAddress(a.address));
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = max - size;
    chunks.push(value.byteLength > room ? value.subarray(0, room) : value);
    size += Math.min(value.byteLength, room);
    if (size >= max) {
      await reader.cancel().catch(() => undefined);
      break;
    }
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

function decodeEntities(s: string): string {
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
      if (!(await hostAllowed(current, allow))) return { ok: false, reason: "blocked" };
      const res = await fetch(current, {
        redirect: "manual",
        signal,
        headers: { accept: "text/html, text/plain;q=0.9", "user-agent": "inspa-context-fetch" },
      });
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel().catch(() => undefined);
        if (hop >= (opts.maxRedirects ?? LINK_FETCH_MAX_REDIRECTS)) return { ok: false, reason: "redirects" };
        current = new URL(location, current);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, reason: "status" };
      }
      const type = (res.headers.get("content-type") ?? "").toLowerCase();
      const html = type.includes("text/html") || type.includes("application/xhtml");
      if (!html && !type.startsWith("text/plain") && !type.startsWith("text/markdown")) {
        await res.body?.cancel().catch(() => undefined);
        return { ok: false, reason: "not-text" };
      }
      const body = await readCapped(res, max);
      const page = html ? extractReadable(body) : { title: "", text: body.replace(/\r\n?/g, "\n").trim() };
      return { ok: true, title: page.title.slice(0, 200), text: capExcerpt(page.text), fetchedAt: new Date().toISOString() };
    }
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    return { ok: false, reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "error" };
  }
}
