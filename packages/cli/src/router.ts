/**
 * The daemon's one router (#11, docs/architecture.md: "Hono on Node 22 instead of bare node:http: typed routes,
 * one middleware for the session token").
 *
 * Every HTTP request goes through one Hono app: the session guard ({@link sessionGuard}, guard.ts) runs first,
 * then the command check ({@link commandCheck}, command-check.ts: a read's query against its `@inspa/protocol`
 * command schema), then the existing handlers, mounted unchanged. Those handlers still answer on the Node
 * request and response (`c.env.incoming` / `c.env.outgoing`) and read their own bodies, so their behaviour, their
 * status codes and their tests are what they were on bare `node:http`. Routes move onto Hono handlers that take the
 * command schemas of `@inspa/protocol` one area at a time, in later slices of #11.
 */
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { getRequestListener, RequestError } from "@hono/node-server";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { matchCommandPath } from "@inspa/protocol";
import { type Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { commandCheck } from "./command-check.js";
import type { CommandRoute } from "./command-routes.js";
import { JSON_HEADERS, sessionGuard, type NodeEnv } from "./guard.js";

/** A handler on the raw Node request and response; it answers the request itself (now or later). */
export type NodeHandler = (req: IncomingMessage, res: ServerResponse) => void;

export interface DaemonRouterOptions {
  /** The per-session token the guard accepts in `X-Inspa-Token`. */
  token: string;
  /** The port the server is bound to; read per request, since it is known only once the server listens. */
  port: () => number;
  /** The existing routes, in today's order: the registries, the API fallback and the built UI's files. */
  handle: NodeHandler;
  /** Answers a request ahead of every route here (true), when it is an open design's (designs-api.ts). */
  take?: (req: IncomingMessage, res: ServerResponse) => boolean | Promise<boolean>;
  /**
   * The commands the router serves itself, as Hono handlers given the request body (command-routes.ts, #12). Each
   * answers its command's path and methods ahead of `handle`; everything else still falls through to `handle`.
   */
  commands?: readonly CommandRoute[];
}

/** The command route that answers `method` on `path`, if any (paths as the protocol writes them, `:name` and `*`). */
export function commandFor(commands: readonly CommandRoute[], method: string, path: string): CommandRoute | undefined {
  const m = method.toUpperCase();
  return commands.find((r) => r.methods.includes(m) && matchCommandPath(r.command.path, path));
}

const jsonError = (error: string, status: number): Response => new Response(JSON.stringify({ error }), { status, headers: JSON_HEADERS });

/** The Hono app: the guard, the command check, the commands served here, then the mounted handlers. */
export function createDaemonRouter(opts: DaemonRouterOptions): Hono<NodeEnv> {
  const app = new Hono<NodeEnv>();
  app.use(sessionGuard(opts.port, opts.token));
  // Reads, and the writes on CHECKED_WRITES, are checked against the command schemas of @inspa/protocol (command-check.ts).
  app.use(commandCheck());
  // The commands served as Hono handlers given the body (command-routes.ts), ahead of the mounted handlers. They are
  // looked up in the one catch-all rather than registered as routes of their own, so every other request takes the
  // same synchronous path to the mounted handlers that it took before.
  const commands = opts.commands ?? [];
  const serve = async (route: CommandRoute, c: Context<NodeEnv>): Promise<Response> => {
    const [status, body] = await route.handle(c);
    return c.body(JSON.stringify(body), status as ContentfulStatusCode, JSON_HEADERS);
  };
  app.all("*", (c): Response | Promise<Response> => {
    const answer = (taken: boolean | undefined): Response | Promise<Response> => {
      if (taken) return RESPONSE_ALREADY_SENT;
      const route = commands.length ? commandFor(commands, c.req.method, c.req.path) : undefined;
      if (route) return serve(route, c);
      opts.handle(c.env.incoming, c.env.outgoing);
      return RESPONSE_ALREADY_SENT;
    };
    const taken = opts.take?.(c.env.incoming, c.env.outgoing);
    return taken instanceof Promise ? taken.then(answer) : answer(taken);
  });
  // A handler that throws before answering gets a JSON 500 (on bare node:http it took the process down).
  app.onError((e, c) => {
    if (c.env.outgoing.headersSent) {
      c.env.outgoing.end();
      return RESPONSE_ALREADY_SENT;
    }
    return jsonError(e instanceof Error ? e.message : String(e), 500);
  });
  return app;
}

/**
 * The router as a `node:http` request listener. The handlers own the request body and the globals stay Node's:
 * `@hono/node-server` neither drains the body nor swaps the global `Request`/`Response`. A request it cannot even
 * turn into a URL (no Host, a malformed Host) is refused the way the guard refuses an unknown Host.
 */
export function createDaemonListener(opts: DaemonRouterOptions): RequestListener {
  const app = createDaemonRouter(opts);
  return getRequestListener(app.fetch, {
    overrideGlobalObjects: false,
    autoCleanupIncoming: false,
    errorHandler: (e) => {
      if (e instanceof RequestError) {
        return jsonError("Forbidden: unknown Host. Open Inspa at http://localhost:" + opts.port() + "/", 403);
      }
      return jsonError(e instanceof Error ? e.message : String(e), 500);
    },
  });
}
