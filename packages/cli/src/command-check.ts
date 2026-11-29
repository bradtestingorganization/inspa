/**
 * Requests checked against the command schemas of `@inspa/protocol` (#11, part 2): the router's second
 * middleware, after the session guard.
 *
 * This slice checks the reads: a `GET` (or `HEAD`) whose path is a described command has its query string
 * parsed with that command's `request` schema, and a query the schema refuses is answered here, before any
 * handler runs, with the reply the routes already give a missing parameter:
 * `400 { ok: false, error, reason: "invalid-request" }`. A request the schemas do not describe goes on as it is.
 * Writes are not checked yet: their handlers read the Node body stream themselves, so a check in front of
 * them would starve them; each write area moves onto a Hono handler that is given the checked body in a later
 * slice of #11.
 *
 * The query is read the way the handlers read it, `URLSearchParams.get`: the first value of a repeated name, and an
 * empty value counts as no value. The check only refuses; the handlers still read the query themselves.
 */
import { findCommand, type Command } from "@inspa/protocol";
import type { MiddlewareHandler } from "hono";
import { JSON_HEADERS, type NodeEnv } from "./guard.js";

/** The query string as the handlers see it: one string per name, the first one given. */
export function queryObject(search: URLSearchParams): Record<string, string> {
  const seen = new Set<string>();
  const first: [string, string][] = [];
  for (const [name, value] of search) {
    if (seen.has(name)) continue;
    seen.add(name);
    first.push([name, value]);
  }
  // fromEntries makes every name an own property, `__proto__` and `constructor` included.
  return Object.fromEntries(first);
}

/** The pathname the handlers match on (server.ts decodes it), or undefined when it does not decode. */
function decodedPath(url: URL): string | undefined {
  try {
    return decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
}

/** One line naming what the schema refused, `"name": Too small: …`. */
export function describeIssues(error: { issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }> }): string {
  return error.issues
    .map((issue) => (issue.path.length ? `"${issue.path.map(String).join(".")}": ${issue.message}` : issue.message))
    .join("; ");
}

/**
 * Check one read against the commands. Returns `undefined` when it may proceed (described and valid, or not
 * described), else the refusal to answer with.
 */
export function checkQuery(method: string, url: URL): { command: Command; error: string } | undefined {
  const m = method.toUpperCase();
  if (m !== "GET" && m !== "HEAD") return undefined;
  const path = decodedPath(url);
  if (path === undefined) return undefined;
  const command = findCommand(m, path);
  if (!command) return undefined;
  const query = queryObject(url.searchParams);
  const parsed = command.request.safeParse(query);
  if (parsed.success) return undefined;
  // The handlers read an empty value as no value (`params.get("theme") || null`), so `?theme=` is as good as no
  // theme: the query also passes when it does with its empty values left out.
  const given = Object.entries(query).filter(([, v]) => v !== "");
  if (given.length < Object.keys(query).length && command.request.safeParse(Object.fromEntries(given)).success) return undefined;
  return { command, error: `${command.name}: invalid query: ${describeIssues(parsed.error)}` };
}

/** The check as a router middleware: a refused read is answered `400 { ok: false, error, reason: "invalid-request" }`. */
export function commandCheck(): MiddlewareHandler<NodeEnv> {
  return async (c, next) => {
    const refused = checkQuery(c.req.method, new URL(c.req.url));
    if (refused) {
      return c.body(JSON.stringify({ ok: false, error: refused.error, reason: "invalid-request" }), 400, JSON_HEADERS);
    }
    await next();
  };
}
