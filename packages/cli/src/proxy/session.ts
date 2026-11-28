/**
 * Sign-in through the local proxy (#1449, zero-config install). See ./index.ts for the proxy.
 *
 * An app behind a login shows its sign-in page in the canvas. The designer signs in there once; for
 * that to hold, the session cookie and the redirects of the sign-in have to survive the hop through
 * the proxy. Two response headers matter, and this module is the only place that changes them.
 *
 * ## Names: where a cookie lives
 * A browser keeps cookies per hostname, not per port, and treats `localhost` and `127.0.0.1` as two
 * unrelated sites. Three addresses are involved: the dev server's (`target`), the proxy's as the
 * browser reached it (`browserHost`: the proxy listens on 127.0.0.1 and answers under every loopback
 * name, see `browserHost()`), and the Inspa UI's, whose page frames the app.
 * - The proxy's port differs from the dev server's, so a cookie the app set for its hostname is sent
 *   to the proxy whenever the two hostnames are the same, and not otherwise.
 * - A cookie is only stored and sent inside a frame when the frame is same-site with the page around
 *   it (`SameSite=Lax`, which browsers also assume when a cookie says nothing). So the frame has to be
 *   under the hostname the Inspa UI was opened with. In Chromium: UI and frame on one name, a form
 *   sign-in in the canvas holds (`e2e/proxy-login.spec.ts`); UI on `127.0.0.1` and frame on `localhost`,
 *   or the reverse, the browser withholds the cookie (measured by hand for #1449, on the ticket).
 *
 * ## What is changed, and nothing else
 * 1. `Location` (`rewriteLocation`): an absolute or protocol-relative URL whose origin is exactly the
 *    dev server's is pointed at the proxy, at the host the browser used, so a redirect does not take
 *    the frame around the proxy. Path, query and fragment are kept as written. A path-only redirect,
 *    a redirect to any other origin (an identity provider, another port, `https:`), one that carries a
 *    user name, and anything that does not parse are returned as they came.
 * 2. `Set-Cookie` (`adjustSetCookie`): passes through byte for byte, with one exception. When the cookie
 *    has a `Domain` attribute that covers the dev server's hostname but not the hostname the browser
 *    used for the proxy (`Domain=localhost`, frame on `127.0.0.1`), the browser would drop the cookie.
 *    The `Domain` attribute is then removed, which makes it a host-only cookie of the name the browser
 *    used: never wider than what the app asked for. Name, value, `Path`, `Expires`, `Max-Age`, `Secure`,
 *    `HttpOnly`, `SameSite`, `Partitioned` and anything else are kept as sent, and a `__Host-` cookie
 *    is never touched, and a header with any byte outside printable ASCII and tab passes as sent.
 *    Rule 2 applies only to a request whose `Host` passed the same check rule 1 uses (`checkedHost`: a
 *    loopback name with the proxy's own port); `keepHeaders` (`--keep-headers`) and a dev server that is
 *    not on this machine turn it off.
 *
 * ## What is not changed, on purpose
 * - `Cookie`, `Origin`, `Referer` and `Host` on the way up: the app's own cross-site request checks see
 *   what the browser sent. `Host` is the proxy's, so an app that compares `Origin` with `Host` agrees;
 *   an app that only accepts a configured origin refuses, and the proxy does not lie to it.
 * - `Secure`, `HttpOnly`, `SameSite`: never removed or weakened.
 * - No cookie, token, code or header value is logged, stored or reported by this module or the proxy.
 *
 * ## Not covered (https://inspa.app/docs/cli.html lists these for users)
 * - Cookies the designer already has for the dev server's own address reach the canvas only when the
 *   Inspa UI, the frame and the dev server share one hostname. Today the UI and the frame are on
 *   `127.0.0.1`; an app run at `localhost` is signed in to again, once, inside the canvas.
 * - An identity provider that only redirects back to a fixed callback URL returns to the dev server's
 *   own address, outside the proxy (and a provider's page usually refuses to be framed at all).
 * - Tokens an app keeps in `localStorage` or `sessionStorage`: storage is per origin, port included.
 * - A redirect made any other way (a `Refresh` header, a `<meta>` refresh, a script) is not rewritten.
 */
import type { HeaderMap } from "./headers.js";

const LOOPBACK_V4 = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** Whether `hostname` (no port; IPv6 with or without brackets) always means this machine. */
export function isLoopbackName(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || LOOPBACK_V4.test(h) || h === "::1" || h === "[::1]";
}

const IP_LITERAL = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[.*\]|[0-9a-f:]*:[0-9a-f:.]*)$/i;

/**
 * The `host:port` the browser reached the proxy under, when the request's `Host` header passed the
 * check: a loopback name with the proxy's own port. Null for anything else (a foreign name pointed at
 * 127.0.0.1, a missing or malformed header, another port). Both header rules key on this one answer:
 * a `Host` that fails it never reaches a `Location`, and its responses' cookies pass through untouched.
 */
export function checkedHost(hostHeader: string | undefined, port: number): string | null {
  const raw = (hostHeader ?? "").trim().toLowerCase();
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):(\d{1,5})$/.exec(raw);
  if (!m || Number(m[2]) !== port || !isLoopbackName(m[1]!)) return null;
  return `${m[1]}:${port}`;
}

/** `checkedHost()`, or `127.0.0.1:<port>` when the header failed the check: the host a `Location` may name. */
export function browserHost(hostHeader: string | undefined, port: number): string {
  return checkedHost(hostHeader, port) ?? `127.0.0.1:${port}`;
}

/** The hostname of a `host:port` (IPv6 without its brackets). */
export function hostnameOf(host: string): string {
  const bracket = /^\[([^\]]*)\]/.exec(host);
  if (bracket) return bracket[1]!.toLowerCase();
  return host.replace(/:\d*$/, "").toLowerCase();
}

export interface Hop {
  /** The dev server's origin as `new URL(...).origin` gives it, e.g. `http://localhost:5173`. */
  target: string;
  /** `host:port` of the proxy as the browser reached it (`browserHost()`), e.g. `127.0.0.1:51234`. */
  browserHost: string;
}

/** A base no dev server has: a reference that resolves to this origin did not name a host. */
const NO_HOST = "http://relative.inspa.invalid";
/** `http://authority` or `//authority` at the start of a value. */
const PLAIN_AUTHORITY = /^(?:http:)?\/\/[^/?#]*/i;
/** What the URL parser drops from the two ends of a reference: C0 controls and spaces. */
// eslint-disable-next-line no-control-regex
const EDGE_SPACE = /^[\u0000-\u0020]+|[\u0000-\u0020]+$/g;
/** Characters the URL parser removes or reads as something else: a value holding one is not "plain". */
// eslint-disable-next-line no-control-regex
const UNUSUAL = /[\u0000-\u001f\\]/;

/**
 * `location` (a `Location` header value) pointed at the proxy when it names the dev server's own
 * origin; otherwise exactly `location`. See rule 1 in the module comment.
 */
export function rewriteLocation(location: string, hop: Hop): string {
  let url: URL;
  let target: URL;
  try {
    url = new URL(location, NO_HOST);
    target = new URL(hop.target);
  } catch {
    return location;
  }
  // A path, a query or a fragment on its own: the browser resolves it against the proxy already.
  if (url.origin === NO_HOST) return location;
  if (url.protocol !== "http:" || target.protocol !== "http:" || url.origin !== target.origin) return location;
  if (url.username || url.password) return location;
  // Written the plain way, the rest of the URL is kept byte for byte. An unusual spelling (a backslash,
  // a tab or a control character somewhere) is written back the way the URL parser read it, which is
  // how the browser reads it too.
  const value = location.replace(EDGE_SPACE, "");
  const plain = UNUSUAL.test(value) ? null : PLAIN_AUTHORITY.exec(value);
  const rest = plain && sameAuthority(plain[0], url) ? value.slice(plain[0].length) : `${url.pathname}${url.search}${url.hash}`;
  return `http://${hop.browserHost}${rest.startsWith("/") ? rest : `/${rest}`}`;
}

/** Whether `prefix` (`http://authority` or `//authority`, as written) is the authority the parser read for `url`. */
function sameAuthority(prefix: string, url: URL): boolean {
  const authority = prefix.replace(/^(?:http:)?\/\//i, "");
  if (!authority) return false;
  try {
    return new URL(`http://${authority}`).host === url.host;
  } catch {
    return false;
  }
}

/** Whether a cookie with `Domain=<domain>` is accepted from, and sent to, `hostname` (RFC 6265 §5.1.3). */
export function domainMatches(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const dom = trimCookie(domain).toLowerCase().replace(/^\./, "");
  if (!dom) return false;
  if (host === dom) return true;
  return !IP_LITERAL.test(host) && host.endsWith(`.${dom}`);
}

/** Printable ASCII plus tab: the only bytes `adjustSetCookie` reads a header made of. */
const PLAIN_COOKIE = /^[\t\x20-\x7e]*$/;
/** The whitespace a cookie parser trims (RFC 6265 §5.2: space and horizontal tab, nothing else). */
const trimCookie = (s: string): string => s.replace(/^[ \t]+|[ \t]+$/g, "");

export interface CookieHop {
  /** The dev server's hostname, e.g. `localhost`. */
  targetHostname: string;
  /** The hostname the browser used for the proxy, e.g. `127.0.0.1`. */
  browserHostname: string;
}

/**
 * One `Set-Cookie` header value for the browser: `value` itself, or `value` without its `Domain`
 * attribute when that attribute covers the dev server's hostname but not the proxy's as the browser
 * reached it. See rule 2 in the module comment.
 */
export function adjustSetCookie(value: string, hop: CookieHop): string {
  // Only a header written in plain printable ASCII is changed: one with any other byte (U+00A0, a
  // control character, non-ASCII) may be read differently by a browser, so it passes through as sent.
  if (!PLAIN_COOKIE.test(value)) return value;
  const parts = value.split(";");
  if (parts.length < 2) return value;
  const eq = parts[0]!.indexOf("=");
  const name = (eq === -1 ? "" : parts[0]!.slice(0, eq)).trim();
  if (/^__host-/i.test(name)) return value;
  let domain: string | undefined;
  const isDomain = (part: string): boolean => /^[ \t]*domain[ \t]*(?:=|$)/i.test(part);
  for (const part of parts.slice(1)) {
    // The last `Domain` attribute is the one a browser uses.
    if (isDomain(part)) domain = part.includes("=") ? part.slice(part.indexOf("=") + 1) : "";
  }
  // No `Domain`, or an empty one last: a host-only cookie already.
  if (domain === undefined || !trimCookie(domain)) return value;
  if (domainMatches(hop.browserHostname, domain)) return value;
  if (!domainMatches(hop.targetHostname, domain)) return value;
  return [parts[0]!, ...parts.slice(1).filter((part) => !isDomain(part))].join(";");
}

/**
 * Apply `adjustSetCookie` to every `Set-Cookie` header of one response, in place. Returns how many
 * cookies were changed (a count only: no name and no value leaves this function).
 */
export function adjustSetCookieHeaders(headers: HeaderMap, hop: CookieHop): number {
  let changed = 0;
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() !== "set-cookie") continue;
    const had = headers[name]!;
    const next = (Array.isArray(had) ? had : [had]).map((value) => {
      const out = adjustSetCookie(value, hop);
      if (out !== value) changed++;
      return out;
    });
    headers[name] = Array.isArray(had) ? next : next[0]!;
  }
  return changed;
}
