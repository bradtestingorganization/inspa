import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve, sep } from "node:path";
import { closeWarmAgents } from "@inspa/core";
import { prepareEditAgent, type EditApiOptions } from "./edit-api.js";
import { createEditRoutes } from "./edit-routes.js";
import { createRoutes } from "./routes/index.js";
import { checkRequest, newSessionToken } from "./guard.js";
import { createDaemonListener } from "./router.js";
import { createCanvasShotApi, type CanvasShooter } from "./canvas-shot-api.js";
import { createExportImageApi, type ExportImageApiOptions } from "./export-image-api.js";
import { createSelectionApi } from "./selection-api.js";

export { readTokens } from "./routes/index.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

export interface InspaServerOptions {
  /** Directory holding the built @inspa/ui (must contain index.html). */
  uiDir: string;
  appUrl: string;
  port: number;
  host?: string;
  /** How many successive ports to try when `port` is busy. */
  maxTries?: number;
  /** Extra API routes (e.g. variants/handoff); returns true when it handled the request. */
  api?: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  /** Enables `POST /api/edit` for this project root (the CLI passes the app's folder). */
  edit?: EditApiOptions;
  /** Project root for read-only endpoints like `GET /api/tokens`. Defaults to `edit.root`. */
  projectRoot?: string;
  /** First-run setup status for `GET /api/setup` (sign-in, screenshot browser; #184). */
  setup?: () => unknown;
  /** Canvas screenshots (#415): the base branch's app URL while Compare with main runs. */
  mainUrl?: () => string | undefined;
  /** Canvas screenshots (#415): injected in tests; default a headless Playwright browser. */
  canvasShooter?: CanvasShooter;
  /** Export as PNG (#471) overrides, e.g. a fake shooter in tests. */
  exportImage?: Omit<ExportImageApiOptions, "appUrl">;
}

export interface InspaServer {
  server: Server;
  port: number;
  url: string;
  /** Per-session token: send it as `X-Inspa-Token` from scripts/tests (see guard.ts). */
  token: string;
  close: () => Promise<void>;
}

function notFound(res: ServerResponse): void {
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((ok, fail) => {
    const onError = (e: Error) => {
      server.off("listening", onListening);
      fail(e);
    };
    const onListening = () => {
      server.off("error", onError);
      ok((server.address() as AddressInfo).port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/**
 * Start the local Inspa server: the built UI, the project/read routes registered in
 * routes/index.ts (#962), /api/canvas/shot (#415), /api/selection (#591), Export as PNG (#471)
 * and (with `edit`) the edit-tool routes in edit-routes.ts. Add new routes to one of those
 * registries, not here. All of them sit behind one Hono router (router.ts, #11) whose one
 * middleware is the session guard (guard.ts).
 */
export async function startInspaServer(opts: InspaServerOptions): Promise<InspaServer> {
  const root = resolve(opts.uiDir);
  const host = opts.host ?? "127.0.0.1";
  const editRoutes = opts.edit ? createEditRoutes(opts.edit) : undefined; // every deterministic-edit tool: see edit-routes.ts (#552)
  const exportImageApi = opts.appUrl ? createExportImageApi({ appUrl: opts.appUrl, ...opts.exportImage }) : undefined; // Export as PNG (#471)
  const projectRoot = opts.projectRoot ?? opts.edit?.root;
  // Cached screenshots of off-screen / zoomed-out canvas screens (#415).
  // Kept on disk under the project's .inspa/ (load perf): a restarted Inspa opens on its last shots.
  const canvasShots = createCanvasShotApi({ appUrl: opts.appUrl, ...(projectRoot ? { root: projectRoot } : {}), ...(opts.mainUrl ? { mainUrl: opts.mainUrl } : {}), ...(opts.canvasShooter ? { shoot: opts.canvasShooter } : {}) });
  const routes = createRoutes({ appUrl: opts.appUrl, projectRoot, editEnabled: !!editRoutes, ...(opts.setup ? { setup: opts.setup } : {}) });
  // MCP read selection (#591): GET/PUT /api/selection. A selection also starts the edit agent (#1371),
  // so it is warm by the time the designer sends a prompt.
  const editOpts = opts.edit;
  const selectionApi = createSelectionApi({ ...(editOpts ? { onSelect: () => prepareEditAgent(editOpts) } : {}), ...(projectRoot ? { root: projectRoot } : {}) });
  const token = newSessionToken();
  let boundPort = -1;
  // The existing handlers, in their order, mounted behind the router (router.ts, #11), whose one
  // middleware is the session guard (guard.ts): a request reaches them only once the guard passed it.
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    // Project/read routes live in routes/index.ts (#962); edit-tool routes in edit-routes.ts (#552).
    if (routes(req, res, path)) return;
    if (canvasShots.handle(req, res, path) || selectionApi(req, res, path)) return;
    // Edit-tool routes live in edit-routes.ts (#552). Each matches only its own paths, so
    // trying export-image after them is equivalent to the old interleaved order.
    if (editRoutes?.(req, res, path) || exportImageApi?.(req, res, path)) return;
    if (path.startsWith("/api/") && opts.api) {
      void opts.api(req, res).then(
        (handled) => {
          if (!handled) notFound(res);
        },
        (e: unknown) => {
          if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
        },
      );
      return;
    }
    if (path.startsWith("/api/")) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "not found" }));
    }
    let file = normalize(join(root, path));
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403);
      return res.end();
    }
    if (!existsSync(file) || statSync(file).isDirectory()) {
      const index = join(file, "index.html");
      // Single-page app: unknown non-asset paths fall back to index.html.
      file = existsSync(index) ? index : extname(path) ? "" : join(root, "index.html");
    }
    if (!file || !existsSync(file)) {
      res.writeHead(404);
      return res.end("Not found");
    }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  };
  const server = createServer(createDaemonListener({ token, port: () => boundPort, handle }));

  // No WebSocket routes yet; still apply the same Host/Origin checks so a future one can't skip them.
  server.on("upgrade", (req, socket) => {
    const denied = checkRequest(req, boundPort, token, true);
    const [status, text] = denied ? [denied.status, "Forbidden"] : [404, "Not Found"];
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  });

  const maxTries = opts.port === 0 ? 1 : (opts.maxTries ?? 20);
  let port = opts.port;
  for (let attempt = 0; ; attempt++) {
    try {
      port = await listen(server, port, host);
      boundPort = port;
      break;
    } catch (e) {
      // EACCES: on Windows, ports inside Hyper-V/WinNAT excluded ranges refuse to bind; treat like "busy".
      const code = (e as NodeJS.ErrnoException).code;
      if ((code !== "EADDRINUSE" && code !== "EACCES") || attempt + 1 >= maxTries) throw e;
      port++;
    }
  }
  const close = () =>
    new Promise<void>((ok) => {
      closeWarmAgents(); // #1371: the agent kept warm for the design session goes with the server
      server.closeAllConnections();
      server.close(() => ok());
    }).then(() => canvasShots.close());
  return { server, port, url: `http://${host === "0.0.0.0" ? "localhost" : host}:${port}/`, token, close };
}
