/**
 * Request guard for the local Inspa server (#145, from security feedback #144).
 *
 * The server drives a coding agent and pushes branches with the designer's own
 * credentials, so it must only obey the Inspa UI it serves itself:
 *
 * 1. **Host check (all routes, incl. static files and WebSocket upgrades):** the
 *    `Host` header must be `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>`.
 *    This defeats DNS rebinding (a foreign hostname resolving to 127.0.0.1).
 * 2. **Mutating methods** (POST/PUT/PATCH/DELETE) need `Content-Type: application/json`
 *    (415 otherwise), which forces a CORS preflight that we never answer, and either
 *    - an `Origin` equal to the UI's own origin (what browsers send on every POST), or
 *    - `X-Inspa-Token: <token>`, a random per-session token for non-browser clients.
 *    Missing Origin and missing token is 403.
 * 3. **WebSocket upgrades** need a same-origin `Origin` (or the token), like mutations.
 *
 * Design choice: same-origin `Origin` is the primary check, because the UI is served
 * from this very server, so the browser already sends the right Origin and the UI
 * needs no secret injected into its HTML. The token exists only so scripts and tests
 * can call the API without faking an Origin; it is never served to any page.
 *
 * The daemon's router (router.ts, #11) runs {@link checkRequest} as one middleware, {@link sessionGuard},
 * in front of every route; WebSocket upgrades are checked in server.ts's `upgrade` handler.
 */
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export const TOKEN_HEADER = "x-inspa-token";

const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"];
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface GuardResult {
  status: number;
  error: string;
}

export function newSessionToken(): string {
  return randomBytes(24).toString("hex");
}

/** The hosts (`name:port`) the server answers to. */
export function allowedHosts(port: number): string[] {
  return LOOPBACK_NAMES.map((name) => `${name}:${port}`);
}

/** The origins (`http://name:port`) allowed to mutate state. */
export function allowedOrigins(port: number): string[] {
  return allowedHosts(port).map((h) => `http://${h}`);
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function hasToken(req: IncomingMessage, token: string): boolean {
  const got = header(req, TOKEN_HEADER);
  return !!got && got.length === token.length && got === token;
}

function originOk(req: IncomingMessage, port: number): boolean {
  const origin = header(req, "origin");
  return !!origin && allowedOrigins(port).includes(origin.toLowerCase());
}

/**
 * Check one request. Returns `undefined` when it may proceed, else the status and
 * reason to reject it with. `upgrade` marks a WebSocket upgrade.
 */
export function checkRequest(
  req: IncomingMessage,
  port: number,
  token: string,
  upgrade = false,
): GuardResult | undefined {
  const host = (header(req, "host") ?? "").toLowerCase();
  if (!allowedHosts(port).includes(host)) {
    return { status: 403, error: "Forbidden: unknown Host. Open Inspa at http://localhost:" + port + "/" };
  }
  const method = (req.method ?? "GET").toUpperCase();
  if (upgrade) {
    if (originOk(req, port) || hasToken(req, token)) return undefined;
    return { status: 403, error: "Forbidden: cross-origin WebSocket" };
  }
  if (!MUTATING.has(method)) return undefined;
  // Origin/token first, so a cross-origin request gets 403 whatever its body type.
  if (!originOk(req, port) && !hasToken(req, token)) {
    return { status: 403, error: "Forbidden: requests must come from the Inspa UI" };
  }
  const type = (header(req, "content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/json") {
    return { status: 415, error: "Content-Type must be application/json" };
  }
  return undefined;
}

/** The bindings `@hono/node-server` hands every request: the raw Node request and response. */
export interface NodeEnv {
  Bindings: { incoming: IncomingMessage; outgoing: ServerResponse };
}

/**
 * The guard as the router's one middleware (#11): every HTTP request goes through {@link checkRequest}
 * before any route sees it, and a refusal is answered here with `{ error }`. `port` is read per request
 * because the server only knows its port once it is listening.
 */
export function sessionGuard(port: () => number, token: string): MiddlewareHandler<NodeEnv> {
  return async (c, next) => {
    const denied = checkRequest(c.env.incoming, port(), token);
    if (denied) {
      return c.body(JSON.stringify({ error: denied.error }), denied.status as ContentfulStatusCode, JSON_HEADERS);
    }
    await next();
  };
}

/** The headers `sendJson` (http.ts) writes, so a refusal looks the same as it did before the router. */
export const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } as const;
