/**
 * The desktop launcher server (#1464): a loopback HTTP server that runs with no project chosen and
 * opens projects on request. `inspa desktop` starts it; the desktop window loads its URL.
 *
 * ## Interface
 * `startLauncherServer({ port, version?, host?, sessions?, routesDir? })` resolves with
 * `{ url, port, token, pid, sessions, routes, close() }`. `close()` stops the HTTP server, runs every
 * `onClose` hook and stops every project session (and dev server) the launcher started.
 *
 * Security is guard.ts, unchanged, exactly as the project server uses it: bound to 127.0.0.1, `Host`
 * must be this server's loopback address, and a POST/PUT/PATCH/DELETE needs `Content-Type:
 * application/json` plus a same-origin `Origin` or the `X-Inspa-Token` header. The guard runs before
 * any route, so a route cannot opt out.
 *
 * ## Adding a route
 * Add ONE file to `routes/` that exports `route` (one {@link LauncherRoute}) or `routes` (an array).
 * Nothing is registered anywhere: the folder is read when the server starts (as mcp/tools/index.ts
 * does for MCP tools). Tests, typings and files that export neither are skipped. Two routes with the
 * same method and path stop the server from starting.
 *
 *     // routes/example.ts
 *     import type { LauncherRoute } from "../server.js";
 *     export const route: LauncherRoute = {
 *       method: "POST",
 *       path: "/api/launcher/example",      // exact; "/api/launcher/files/*" matches everything under it
 *       async handle({ json, launcher }) {
 *         const body = await json();        // parsed JSON body: 400 when malformed, 413 over 64 KB
 *         return { status: 200, body: { projects: launcher.sessions.list() } };
 *       },
 *     };
 *
 * A handler returns `{ status?, body }` (sent as JSON), or writes to `res` itself and returns nothing
 * (streams, static files). To refuse, throw an error with a numeric `status` (e.g. `OpenError`): it is
 * answered as `{ error: message }` with that status; any other throw is a 500. A route that keeps state
 * or starts processes puts it in `launcher.state` (a Map, keyed by the route's own name) and registers
 * `launcher.onClose(fn)` so it is cleaned up with the launcher. An exact path wins over a `/*` prefix,
 * and the longest prefix wins among prefixes.
 *
 * Routes shipped here: `GET /api/launcher/health` (routes/health.ts), `POST /api/launcher/open`
 * (routes/open.ts), and the launcher's own page, `GET /*` (routes/ui.ts).
 */
import { readdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkRequest, newSessionToken } from "../guard.js";
import { bodyErrorStatus, BadJsonError, BodyTooLargeError, readJsonBody, sendJson } from "../http.js";
import { recentsPath, recordRecent } from "./recents.js";
import { createProjectSessions, type LaunchProject, type ProjectSessions } from "./session.js";

/** What every route can reach. */
export interface LauncherContext {
  /** The launcher's base URL, e.g. `http://127.0.0.1:51234/`. */
  url: string;
  port: number;
  /** The CLI version, for health and update checks. */
  version: string;
  /** The project sessions this launcher started. */
  sessions: ProjectSessions;
  /** The project `inspa` was run in. */
  project?: LaunchProject;
  /** Per-route state that must outlive one request; key it by the route's own name. */
  state: Map<string, unknown>;
  /** Run `fn` when the launcher closes (stop what the route started). */
  onClose(fn: () => void | Promise<void>): void;
}

export interface LauncherCall {
  req: IncomingMessage;
  res: ServerResponse;
  /** The request URL, parsed (pathname is decoded in `path`). */
  url: URL;
  path: string;
  /** The JSON request body. An empty body is `{}`. */
  json(maxBytes?: number): Promise<unknown>;
  launcher: LauncherContext;
}

export interface LauncherReply {
  /** Default 200. */
  status?: number;
  body: unknown;
}

export interface LauncherRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Exact path, or a prefix ending in `/*`. */
  path: string;
  handle(call: LauncherCall): Promise<LauncherReply | void> | LauncherReply | void;
}

export interface LauncherServerOptions {
  /** 0 picks a free port; a busy one the next free one. */
  port: number;
  project?: LaunchProject;
  host?: string;
  version?: string;
  /** Tests inject sessions that run a fixture instead of the CLI. */
  sessions?: ProjectSessions;
  /** The folder of route modules. Default: `routes/` next to this file. */
  routesDir?: string;
}

export interface LauncherServer {
  url: string;
  port: number;
  /** Send as `X-Inspa-Token` from non-browser clients (guard.ts). */
  token: string;
  pid: number;
  sessions: ProjectSessions;
  /** The discovered routes, in file order. */
  routes: LauncherRoute[];
  /** Stop the server and everything the launcher started. */
  close(): Promise<void>;
}

export const ROUTES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "routes");
const MAX_BODY_BYTES = 64 * 1024;

/** Route module file names in a folder: `x.js` in dist, `x.ts` from source; no tests or typings. */
export function routeModuleFiles(dir: string = ROUTES_DIR): string[] {
  return readdirSync(dir)
    .filter((f) => /\.(js|ts)$/.test(f) && !/\.d\.ts$/.test(f) && !/\.test\.(js|ts)$/.test(f))
    .sort();
}

/** The routes one module contributes: its `routes` array, else its single `route`, else none (a helper module). */
export function routesOf(mod: Record<string, unknown>): LauncherRoute[] {
  if (Array.isArray(mod.routes)) return mod.routes as LauncherRoute[];
  return mod.route ? [mod.route as LauncherRoute] : [];
}

/** Every route in the folder, in file order. Throws when two share a method and path. */
export async function discoverRoutes(dir: string = ROUTES_DIR): Promise<LauncherRoute[]> {
  const seen = new Map<string, string>();
  const all: LauncherRoute[] = [];
  for (const file of routeModuleFiles(dir)) {
    const mod = (await import(pathToFileURL(path.join(dir, file)).href)) as Record<string, unknown>;
    for (const route of routesOf(mod)) {
      const key = `${route.method} ${route.path}`;
      const first = seen.get(key);
      if (first) throw new Error(`Launcher route ${key} is defined twice: in ${first} and ${file}`);
      seen.set(key, file);
      all.push(route);
    }
  }
  return all;
}

/** The route for a request: an exact path first, else the longest matching `/*` prefix. */
export function matchRoute(routes: readonly LauncherRoute[], method: string, pathname: string): LauncherRoute | undefined {
  let best: LauncherRoute | undefined;
  for (const route of routes) {
    if (route.method !== method) continue;
    if (route.path === pathname) return route;
    if (route.path.endsWith("/*") && pathname.startsWith(route.path.slice(0, -1)) && (!best || route.path.length > best.path.length)) best = route;
  }
  return best;
}

function errorStatus(e: unknown): number {
  if (e instanceof BadJsonError || e instanceof BodyTooLargeError) return bodyErrorStatus(e);
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 600 ? status : 500;
}

export async function startLauncherServer(opts: LauncherServerOptions): Promise<LauncherServer> {
  const host = opts.host ?? "127.0.0.1";
  const routes = await discoverRoutes(opts.routesDir);
  const sessions = opts.sessions ?? createProjectSessions({ homeUrl: () => launcher.url, ...(opts.project ? { project: opts.project } : {}) });
  const token = newSessionToken();
  const closers: Array<() => void | Promise<void>> = [];
  const launcher: LauncherContext = {
    url: "",
    port: -1,
    version: opts.version ?? "0.0.0",
    sessions,
    ...(opts.project ? { project: opts.project } : {}),
    state: new Map(),
    onClose: (fn) => void closers.push(fn),
  };

  const server = createServer((req, res) => {
    const denied = checkRequest(req, launcher.port, token);
    if (denied) return sendJson(res, denied.status, { error: denied.error });
    const url = new URL(req.url ?? "/", launcher.url);
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, { error: "Bad path" });
    }
    const route = matchRoute(routes, (req.method ?? "GET").toUpperCase(), pathname);
    if (!route) return sendJson(res, 404, { error: "not found" });
    const call: LauncherCall = {
      req,
      res,
      url,
      path: pathname,
      json: (maxBytes = MAX_BODY_BYTES) => readJsonBody(req, { maxBytes, empty: {} }),
      launcher,
    };
    void Promise.resolve()
      .then(() => route.handle(call))
      .then(
        (reply) => {
          if (reply && !res.headersSent) sendJson(res, reply.status ?? 200, reply.body);
        },
        (e: unknown) => {
          if (res.headersSent) return void res.end();
          sendJson(res, errorStatus(e), { error: e instanceof Error ? e.message : String(e) });
        },
      );
  });
  // No WebSocket routes yet; the guard still runs so a future one can't skip it.
  server.on("upgrade", (req, socket) => {
    const denied = checkRequest(req, launcher.port, token, true);
    const [status, text] = denied ? [denied.status, "Forbidden"] : [404, "Not Found"];
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  });

  const listen = (port: number) =>
    new Promise<void>((ok, fail) => {
      server.once("error", fail);
      server.listen(port, host, () => {
        server.off("error", fail);
        ok();
      });
    });
  for (let port = opts.port; ; port++) {
    try {
      await listen(port);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || port >= opts.port + 100 || port >= 65535) throw e;
    }
  }
  // First in the list, before anything is opened.
  if (opts.project) recordRecent(recentsPath(), opts.project.root, opts.project.url ? { url: opts.project.url } : {});
  launcher.port = (server.address() as AddressInfo).port;
  launcher.url = `http://${host}:${launcher.port}/`;

  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
      await Promise.allSettled(closers.map((fn) => fn()));
      await sessions.closeAll();
    })());
  return { url: launcher.url, port: launcher.port, token, pid: process.pid, sessions, routes, close };
}
