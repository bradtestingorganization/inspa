/**
 * What the local proxy refuses before it forwards anything (#1722). See ./index.ts for the proxy.
 *
 * Node's HTTP parser already answers most broken requests by itself (a bad request line, a header with
 * a byte it does not allow, conflicting `Content-Length` / `Transfer-Encoding`, headers over its size
 * limit: `400` or `431`, and the request never reaches the proxy's handler). What it lets through, and
 * what the proxy must not forward, is checked here:
 *
 * - `Host` must be sent exactly once. Node keeps the first of two `Host` headers in `req.headers` while
 *   `rawHeaders` holds both, so "which one is the host" depends on who reads the request. The proxy does
 *   not pick one: two `Host` headers (even equal ones) are refused, as is a request with none (HTTP/1.0;
 *   Node refuses an HTTP/1.1 one itself).
 * - A `Host` value is one `host[:port]`: no comma (a list of hosts in one line), no space, tab or other
 *   control character, and nothing outside printable ASCII. Anything else of the value (a name the proxy
 *   does not answer to, an `@`, an empty value) is left to `checkedHost()` in ./session.ts, as before.
 * - The request line names HTTP/1.0 or HTTP/1.1. Node takes a line with no version (`GET /a`) as HTTP/0.9
 *   and still reads the headers behind it; that is no request a browser sends, and none is forwarded.
 * - The request target is a path (`/...`), or `*` for `OPTIONS`. An absolute URL (`GET http://a/ HTTP/1.1`)
 *   names a host of its own next to `Host`, so it is refused too.
 *
 * Each problem is a short fixed sentence: it never quotes the request, so it can go into an answer or a
 * log line without carrying a cookie, a token or a header value along.
 *
 * A refusal ends the connection (#1743): the `400` carries `Connection: close`, and a request that
 * arrives behind the refused one on the same connection (pipelined, or an upgrade) is never forwarded
 * and gets no answer of its own; the connection closes once the answers in front of it are out.
 * Once a request on a connection is malformed, nothing that follows on it can be framed with trust.
 */
import type { IncomingMessage } from "node:http";

/** Connections a request was refused on (#1743). Keyed by socket, so a closed connection leaves no entry. */
const refused = new WeakSet<object>();

/** Mark the connection a request was just refused on: nothing more is forwarded from it. */
export function refuseConnection(socket: object): void {
  refused.add(socket);
}

/** Whether a request on this connection was refused before: then this one is not forwarded either. */
export function connectionRefused(socket: object | null | undefined): boolean {
  return socket != null && refused.has(socket);
}

/** Printable ASCII without space and comma: one `host[:port]`, as far as the proxy needs to know. */
const HOST_VALUE = /^[\x21-\x2b\x2d-\x7e]*$/;

/** Why the proxy refuses this request without forwarding it, or null when it may go on. */
export function requestProblem(req: Pick<IncomingMessage, "method" | "url" | "rawHeaders" | "httpVersion">): string | null {
  if (req.httpVersion !== "1.1" && req.httpVersion !== "1.0") return "the request line is not HTTP/1.0 or HTTP/1.1";
  const hosts: string[] = [];
  const raw = req.rawHeaders;
  for (let i = 0; i < raw.length; i += 2) if (raw[i]!.toLowerCase() === "host") hosts.push(raw[i + 1] ?? "");
  if (hosts.length === 0) return "the request has no Host header";
  if (hosts.length > 1) return "the request has more than one Host header";
  if (!HOST_VALUE.test(hosts[0]!.trim())) return "the Host header is not one host name";
  const url = req.url ?? "";
  if (!url.startsWith("/") && !(req.method === "OPTIONS" && url === "*")) return "the request target is not a path";
  return null;
}

/** A name for an error that is safe to log: its code (`ERR_INVALID_ARG_TYPE`) or its class, never its message. */
export function errorName(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code)) return code;
  return err instanceof Error ? err.constructor.name : typeof err;
}

/** The proxy's line for an exception it caught while handling one request: no URL, header or body in it. */
export function failureLine(err: unknown, status: number): string {
  return `Inspa proxy: a request failed inside the proxy (${errorName(err)}); it was answered with ${status} and the proxy keeps running.`;
}
