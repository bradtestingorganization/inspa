/**
 * `GET /*`: the launcher's own page (#1465).
 *
 * `/` is `launcher.html` from the built @inspa/ui (the launcher entry, packages/ui/src/launcher/); every
 * other path is a file of that build (`/assets/*`, `/favicon.svg`). The editor's `index.html` is not served
 * here: the editor belongs to a project's own server. An exact route always wins over this prefix, and an
 * unknown `/api/*` path is still a JSON 404, so adding an API route never involves this file.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LauncherRoute } from "../server.js";

export const LAUNCHER_PAGE = "launcher.html";

/**
 * The launcher page's Content-Security-Policy (#1466): only its own files, its own API, and WebSockets on loopback.
 * The page has no inline script and loads nothing remote; links that leave go to the browser (the desktop shell, or
 * a new tab), which a CSP does not restrict. Inline styles stay allowed for React's style props and the design system.
 */
export const LAUNCHER_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  // A video somebody picks on the page is looked at here before it is saved.
  "media-src 'self' blob:",
  "connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
  // The tabs: each open project's canvas, which its own server on this computer serves.
  "frame-src http://127.0.0.1:* http://localhost:*",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

/** The built @inspa/ui (its dist/), found the way the CLI's `findUiDir` does. `INSPA_UI_DIR` overrides. */
export function launcherUiDir(): string {
  if (process.env.INSPA_UI_DIR) return process.env.INSPA_UI_DIR;
  try {
    return path.join(path.dirname(createRequire(import.meta.url).resolve("@inspa/ui/package.json")), "dist");
  } catch {
    // The monorepo layout: packages/cli/{src,dist}/launcher/routes -> packages/ui/dist.
    return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "ui", "dist");
  }
}

/** The file a request path stands for inside `root`, or undefined when there is none to serve. */
export function launcherFile(root: string, pathname: string): string | undefined {
  if (pathname === "/" || pathname === `/${LAUNCHER_PAGE}`) return path.join(root, LAUNCHER_PAGE);
  const file = path.normalize(path.join(root, pathname));
  if (!file.startsWith(root + path.sep) || path.extname(file) === ".html") return undefined;
  return existsSync(file) && statSync(file).isFile() ? file : undefined;
}

export const route: LauncherRoute = {
  method: "GET",
  path: "/*",
  handle({ res, path: pathname }) {
    if (pathname.startsWith("/api/")) return { status: 404, body: { error: "not found" } };
    const root = path.resolve(launcherUiDir());
    const file = launcherFile(root, pathname);
    if (!file) return { status: 404, body: { error: "not found" } };
    if (!existsSync(file)) {
      res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
      res.end(`The Inspa launcher's page isn't built (no ${file}). Run \`npm run build\` in the Inspa folder first.\n`);
      return;
    }
    const page = path.basename(file) === LAUNCHER_PAGE;
    res.writeHead(200, {
      "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
      // The page names its hashed assets, so it is always fetched fresh; the assets never change under one name.
      "cache-control": page ? "no-cache" : pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      "x-content-type-options": "nosniff",
      ...(page ? { "content-security-policy": LAUNCHER_CSP } : {}),
    });
    createReadStream(file).pipe(res);
  },
};
