/**
 * The built-in static server of an HTML/CSS project (the HTML/CSS workflow docs page). It stands where a
 * React app's dev server stands: `inspa` starts it in the project folder and puts its local proxy
 * (../proxy) in front of it, which adds the overlay, so every Inspa tool works on the pages.
 *
 * - Every `.html` file it serves (pages and the partials `<html-include>` fetches) is stamped with
 *   `data-inspa-src="file:line:col"` (`stampHtml` in @inspa/core): selecting an element points at the
 *   line the designer wrote, in the page or in the partial.
 * - Live reload: a page gets a small script that listens on `/__inspa_static/events`. A change to a
 *   `.css` file swaps the stylesheets in place; any other change reloads the page. Off with
 *   `liveReload: false` (screenshots: a page with an open event stream never goes network-idle).
 * - Only files inside the folder are served, never a dotted path (`.git`, `.inspa`, `.env`), and only
 *   on 127.0.0.1. Nothing is cached: what is on disk is what the canvas shows.
 */
import { createReadStream, readFileSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { HTML_TAKE_PARAM, htmlTakePage, stampHtml } from "@inspa/core";

export const EVENTS_PATH = "/__inspa_static/events";
/** How a partial (an `.html` file with no `<html>`) is sent. */
export const PARTIAL_TYPE = "text/plain; charset=utf-8";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

/** The script a page gets for live reload. */
export const LIVE_RELOAD_SCRIPT = `<script data-inspa-overlay="live-reload">(() => {
  const events = new EventSource(${JSON.stringify(EVENTS_PATH)});
  events.onmessage = (e) => {
    const change = JSON.parse(e.data);
    if (change.type !== "css") return location.reload();
    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
      const url = new URL(link.href);
      url.searchParams.set("inspa", String(Date.now()));
      link.href = url.href;
    }
  };
})();</script>`;

/** Folders whose changes never reload the page. */
const QUIET = /(^|[\\/])(\.git|\.inspa|node_modules|handoffs)([\\/]|$)/;

export interface StaticServerOptions {
  root: string;
  /** Default 0: a free port. */
  port?: number;
  /** Default true. */
  liveReload?: boolean;
}

export interface StaticServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

/** `html` with the live-reload script before `</body>` (or at the end). */
export function withLiveReload(html: string): string {
  const at = html.toLowerCase().lastIndexOf("</body>");
  return at < 0 ? html + LIVE_RELOAD_SCRIPT : html.slice(0, at) + LIVE_RELOAD_SCRIPT + html.slice(at);
}

/** The file inside `root` that `pathname` names, or null (outside, dotted, or not there). */
export function resolveStaticPath(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const parts = decoded.split(/[\\/]+/).filter(Boolean);
  if (parts.some((p) => p.startsWith("."))) return null;
  let file = path.resolve(root, ...parts);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  try {
    if (statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!statSync(file).isFile()) return null;
    const real = realpathSync(file);
    return real === root || real.startsWith(root + path.sep) ? real : null;
  } catch {
    return null;
  }
}

export function startStaticServer(opts: StaticServerOptions): Promise<StaticServer> {
  const root = realpathSync(opts.root);
  const live = opts.liveReload ?? true;
  const clients = new Set<ServerResponse>();
  let watcher: FSWatcher | null = null;
  let pending: { type: "css" | "reload"; file: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const send = () => {
    timer = undefined;
    if (!pending) return;
    const line = `data: ${JSON.stringify(pending)}\n\n`;
    pending = null;
    // On Linux a file saved by replacing it is watched once: Node goes on watching the one it replaced.
    if (process.platform === "linux") listen();
    for (const res of clients) res.write(line);
  };
  const listen = () => {
    const last = watcher;
    try {
      watcher = watch(root, { recursive: true }, (_event, name) => {
        const file = String(name ?? "");
        if (!file || QUIET.test(file)) return;
        const type = file.toLowerCase().endsWith(".css") && pending?.type !== "reload" ? "css" : "reload";
        pending = { type, file: file.split(path.sep).join("/") };
        timer ??= setTimeout(send, 60);
      });
      watcher.on("error", () => undefined);
    } catch {
      watcher = null; // no recursive watch here: the page is still served, without live reload
    }
    last?.close();
  };
  if (live) listen();

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === EVENTS_PATH) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(": inspa\n\n");
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    const file = resolveStaticPath(root, url.pathname);
    if (!file) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }).end(`Not found: ${url.pathname}`);
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const type = TYPES[ext] ?? "application/octet-stream";
    const headers = { "Content-Type": type, "Cache-Control": "no-store" };
    if (ext === ".html" || ext === ".htm") {
      const rel = path.relative(root, file).split(path.sep).join("/");
      // An explore frame's HTML take (DX-14): the page with the take in place, from its git-ignored copy. Not stamped:
      // the page's lines aren't the take's, so the canvas edits the take only after Make it real.
      if (url.searchParams.has(HTML_TAKE_PARAM)) {
        const preview = htmlTakePage(root, rel, url.searchParams);
        const body = preview === undefined ? undefined : Buffer.from(live ? withLiveReload(preview) : preview, "utf8");
        if (!body) res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }).end(`Not found: ${url.pathname}`);
        else res.writeHead(200, { ...headers, "Content-Length": body.length }).end(req.method === "HEAD" ? undefined : body);
        return;
      }
      const stamped = stampHtml(readFileSync(file, "utf8"), rel).code;
      // A partial (no <html>) is not a page: it gets no script of its own, and it is sent as text so that the proxy
      // puts no overlay into it either (`<html-include>` reads it with fetch; only the page runs scripts).
      const page = /<html[\s>]/i.test(stamped);
      const body = Buffer.from(live && page ? withLiveReload(stamped) : stamped, "utf8");
      res.writeHead(200, { ...headers, ...(page ? {} : { "Content-Type": PARTIAL_TYPE }), "Content-Length": body.length });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    res.writeHead(200, { ...headers, "Content-Length": statSync(file).size });
    if (req.method === "HEAD") res.end();
    else createReadStream(file).pipe(res);
  };

  const server: Server = createServer((req, res) => {
    try {
      handle(req, res);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(String((e as Error).message));
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      let closing: Promise<void> | undefined;
      resolve({
        url: `http://127.0.0.1:${port}/`,
        port,
        close: () =>
          (closing ??= new Promise<void>((done) => {
            if (timer) clearTimeout(timer);
            watcher?.close();
            for (const c of clients) c.end();
            clients.clear();
            server.close(() => done());
            server.closeAllConnections?.();
          })),
      });
    });
  });
}
