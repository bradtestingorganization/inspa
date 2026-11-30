/**
 * `POST /__inspa/source-text` (#1614): the text a webpack module version was compiled from, when its
 * code does not carry its own source map.
 *
 * With an `eval` devtool (Next, a hand-written `eval-*` config) each module's code ends with its own
 * map, and the page reads the text from there. With any other devtool (Create React App's
 * `cheap-module-source-map`) every module's text is in the map of the script the module came in (the
 * bundle, a lazy chunk, a hot update), a file of megabytes. The page does not read that itself: a fetch
 * that big, and the garbage it leaves, cost the app's next load its compiled-code cache (measured on
 * CRA: about 20 ms a load). It asks the proxy instead, which is next to the dev server, for one file:
 *
 *   POST /__inspa/source-text   { script, id, file, code }  →  200 { text }  |  404 { reason }
 *
 *   - `script`: the URL of the script the module version came in, as the page loaded it (on this proxy);
 *   - `id`: the module's webpack id (`./src/App.tsx`);
 *   - `file`: the project-relative file whose text is asked for;
 *   - `code`: the module's code as the page runs it (`Function.prototype.toString` of its factory).
 *
 * Which version: a script's URL can serve another build by now (`bundle.js` is rebuilt at every save),
 * and a newer build's map would put the old element's numbers in the new text. So the text is only given
 * when the script the dev server serves NOW has, for module `id`, a factory whose whole text is exactly
 * the page's `code` (found in the script's syntax tree, `webpackModuleFactories` in @inspa/core: not any
 * substring, so the check does not rest on the page sending its real code),
 * and the map is the one of that same build: the script is fetched, then its map, then the script again,
 * and both script reads must be equal. Anything else (code not found, a build in between, no map, a map
 * without the file's text, too big, too slow) is a 404, and the element gets no location.
 *
 * Bounded: scripts and maps up to `MAX_BYTES`, each request to the dev server up to `TIMEOUT_MS`; a
 * script's parsed map is kept for the last `CACHE_ENTRIES` script texts (by their hash), and concurrent
 * requests for one script share one read.
 */
import { createHash } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import path from "node:path";
import { webpackModuleFactories } from "@inspa/core";

export const SOURCE_TEXT_PATH = "/__inspa/source-text";
export const MAX_BYTES = 64 * 1024 * 1024;
export const TIMEOUT_MS = 15_000;
const CACHE_ENTRIES = 16;
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

/** GET `pathAndQuery` from the dev server as text: null on anything but a 200 within the bounds. */
export type Fetch = (pathAndQuery: string) => Promise<string | null>;

export function fetchFromTarget(target: URL, maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS, agent?: http.Agent): Fetch {
  return (pathAndQuery) =>
    new Promise((resolve) => {
      const req = (target.protocol === "https:" ? https : http).get(
        {
          hostname: target.hostname.replace(/^\[|\]$/g, ""),
          port: target.port || (target.protocol === "https:" ? 443 : 80),
          path: pathAndQuery,
          ...(agent ? { agent } : {}),
          headers: { "accept-encoding": "identity", host: target.host },
        },
        (res) => {
          if (res.statusCode !== 200 || Number(res.headers["content-length"] ?? 0) > maxBytes) {
            res.resume();
            resolve(null);
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) {
              req.destroy();
              resolve(null);
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
          res.on("error", () => resolve(null));
        },
      );
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        resolve(null);
      });
      req.on("error", () => resolve(null));
    });
}

/** The last `sourceMappingURL` comment of a script (`//# ` or `/*# `). */
function sourceMappingUrlOf(text: string): string | null {
  const marker = "sourceMappingURL=";
  for (let at = text.lastIndexOf(marker); at >= 0; at = at === 0 ? -1 : text.lastIndexOf(marker, at - 1)) {
    if (!/\/[/*][#@] $/.test(text.slice(Math.max(0, at - 4), at))) continue;
    return /^[^\s*]+/.exec(text.slice(at + marker.length))?.[0] ?? null;
  }
  return null;
}

function dataUrlText(url: string): string | null {
  const comma = url.indexOf(",");
  if (!url.startsWith("data:") || comma < 0) return null;
  const head = url.slice(0, comma);
  const body = url.slice(comma + 1);
  try {
    return /;base64$/i.test(head) ? Buffer.from(body, "base64").toString("utf8") : decodeURIComponent(body);
  } catch {
    return null;
  }
}

/** A map's `sources` entry as a project-relative POSIX path, or null when it is not a file of the project. */
export function projectFileOf(source: string, root: string): string | null {
  let s = source.split("?")[0]!.split("#")[0]!.replace(/\\/g, "/");
  const webpack = /^webpack:\/\/[^/]*\/(.*)$/.exec(s);
  if (webpack) s = webpack[1]!;
  if (s.startsWith("file://")) {
    try {
      s = decodeURIComponent(new URL(s).pathname).replace(/^\/([A-Za-z]:\/)/, "$1");
    } catch {
      return null;
    }
  }
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  let rel: string;
  if (s.startsWith("/") || /^[A-Za-z]:\//.test(s)) {
    const lower = (p: string) => (/^[A-Za-z]:\//.test(p) ? p[0]!.toLowerCase() + p.slice(1) : p);
    const file = lower(s);
    const dir = lower(base);
    if (!file.startsWith(`${dir}/`)) return null;
    rel = file.slice(dir.length + 1);
  } else {
    rel = s.replace(/^(\.\/)+/, "");
  }
  const parts = rel.split("/");
  if (!rel || parts.includes("") || parts.includes("..") || parts.includes("node_modules")) return null;
  return path.posix.normalize(rel);
}

interface ParsedMap {
  /** Project file → its text, for every source of the map that carries one. */
  texts: Map<string, string>;
  /** Module id → the hashes of its factories' whole texts in the script, read when first asked. */
  factories?: Map<string, Set<string>> | null;
}

const sha1 = (text: string): string => createHash("sha1").update(text).digest("hex");

export interface SourceTextService {
  /** The text of `file` in the build the page's module `id` (whose factory is `code`) came from, or null. */
  textOf(scriptPath: string, id: string, file: string, code: string): Promise<string | null>;
}

export function createSourceTextService(root: string, fetch: Fetch): SourceTextService {
  const cache = new Map<string, ParsedMap | null>();
  const inFlight = new Map<string, Promise<{ script: string; map: ParsedMap | null } | null>>();

  const remember = (key: string, map: ParsedMap | null) => {
    cache.delete(key);
    cache.set(key, map);
    while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
  };

  const parse = (json: string): ParsedMap | null => {
    try {
      const raw = JSON.parse(json) as unknown;
      const texts = new Map<string, string>();
      const add = (m: unknown) => {
        if (!m || typeof m !== "object") return;
        const map = m as { sources?: unknown; sourcesContent?: unknown; sourceRoot?: unknown; sections?: unknown };
        if (Array.isArray(map.sections)) {
          for (const section of map.sections as { map?: unknown }[]) add(section?.map);
          return;
        }
        if (!Array.isArray(map.sources) || !Array.isArray(map.sourcesContent)) return;
        const sourceRoot = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
        map.sources.forEach((source: unknown, i: number) => {
          const text = (map.sourcesContent as unknown[])[i];
          if (typeof source !== "string" || typeof text !== "string") return;
          const file = projectFileOf(sourceRoot && !/^[a-z]+:|^\//i.test(source) ? `${sourceRoot.replace(/\/?$/, "/")}${source}` : source, root);
          // A file named twice in one map with two texts is ambiguous: it gets none.
          if (file === null) return;
          if (texts.has(file) && texts.get(file) !== text) texts.set(file, "\u0000ambiguous");
          else texts.set(file, text);
        });
      };
      add(raw);
      return { texts };
    } catch {
      return null;
    }
  };

  /** The script as served now and the map of that same build (null map when it has none or it cannot be paired). */
  const read = async (scriptPath: string): Promise<{ script: string; map: ParsedMap | null } | null> => {
    const script = await fetch(scriptPath);
    if (script === null) return null;
    const key = createHash("sha1").update(script).digest("hex");
    if (cache.has(key)) {
      const map = cache.get(key)!;
      remember(key, map);
      return { script, map };
    }
    const ref = sourceMappingUrlOf(script);
    let map: ParsedMap | null = null;
    if (ref) {
      const inline = dataUrlText(ref);
      if (inline !== null) map = parse(inline);
      else if (!ref.startsWith("data:")) {
        const mapPath = new URL(ref, `http://x${scriptPath}`);
        const json = mapPath.host === "x" ? await fetch(`${mapPath.pathname}${mapPath.search}`) : null;
        // The same build: the script is the same after the map was read.
        const again = json === null ? null : await fetch(scriptPath);
        map = json !== null && again === script ? parse(json) : null;
        if (json !== null && again !== script) return { script, map: null }; // a build in between: not remembered
      }
    }
    remember(key, map);
    return { script, map };
  };

  return {
    async textOf(scriptPath, id, file, code) {
      if (!code || !file || !id) return null;
      let pending = inFlight.get(scriptPath);
      if (!pending) {
        pending = read(scriptPath).finally(() => inFlight.delete(scriptPath));
        inFlight.set(scriptPath, pending);
      }
      const got = await pending;
      if (!got || !got.map) return null;
      // Module `id` of the script as it is served now must have a factory that is exactly the page's code.
      if (got.map.factories === undefined) {
        const found = webpackModuleFactories(got.script);
        got.map.factories = found && new Map([...found].map(([key, texts]) => [key, new Set(texts.map(sha1))]));
      }
      if (!got.map.factories?.get(id)?.has(sha1(code))) return null;
      const text = got.map.texts.get(file);
      return text === undefined || text === "\u0000ambiguous" ? null : text;
    },
  };
}

/** Answer `POST /__inspa/source-text` on the proxy at `proxyHost` (the page's own host). */
export function serveSourceText(req: IncomingMessage, res: ServerResponse, service: SourceTextService, proxyHost: string): void {
  const send = (status: number, body: object) => {
    const bytes = Buffer.from(JSON.stringify(body));
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": bytes.length, "Cache-Control": "no-store" });
    res.end(bytes);
  };
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    send(405, { reason: "method" });
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  req.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) req.destroy();
    else chunks.push(chunk);
  });
  req.on("end", () => {
    let ask: { script?: unknown; id?: unknown; file?: unknown; code?: unknown };
    try {
      ask = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof ask;
    } catch {
      send(400, { reason: "body" });
      return;
    }
    if (typeof ask.script !== "string" || typeof ask.id !== "string" || typeof ask.file !== "string" || typeof ask.code !== "string") {
      send(400, { reason: "body" });
      return;
    }
    let script: URL;
    try {
      script = new URL(ask.script);
    } catch {
      send(400, { reason: "script" });
      return;
    }
    // Only a script this proxy served the page.
    if (script.host !== proxyHost || !/^https?:$/.test(script.protocol) || script.pathname.startsWith("/__inspa/")) {
      send(404, { reason: "not-this-proxy" });
      return;
    }
    service.textOf(`${script.pathname}${script.search}`, ask.id, ask.file, ask.code).then(
      (text) => (text === null ? send(404, { reason: "no-text" }) : send(200, { text })),
      () => send(404, { reason: "no-text" }),
    );
  });
}
