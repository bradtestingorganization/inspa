/**
 * The source map of one module the browser runs (#1422), by the module's exact URL.
 *
 * A Vite dev server ends every module with its map as an inline `data:` URL, so one `fetch` of the
 * frame's URL gets both. A hot update loads the module again under a new URL (`?t=...`), and that
 * URL gets its own entry: a version of a module is never mapped through another version's map.
 */
import { decodeSourceMap, type DecodedSourceMap } from "./sourcemap.js";

export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; text(): Promise<string>; headers?: { get(name: string): string | null } }>;

/**
 * Bounds on what one script or map read may cost the page (#1614): a bigger answer, or one that takes
 * longer, is not read, and the elements it was for get no location. (Create React App's development
 * bundle map is 1.7 MB for a small app; a large app's can be tens of MB.)
 */
export const MAX_MAP_BYTES = 48 * 1024 * 1024;
export const MAP_TIMEOUT_MS = 15_000;

export interface MapLoader {
  /** The decoded map of the script at `url`, or null when it has none (or cannot be read). One request per URL, ever. */
  load(url: string): Promise<DecodedSourceMap | null>;
  /**
   * #1372: the decoded map at `mapUrl` itself (a source map, not a script that names one), or null.
   * What a Server Component's module is mapped through: the dev server hands its map out by the module's URL.
   */
  loadMap?(mapUrl: string): Promise<DecodedSourceMap | null>;
}

/** The last `sourceMappingURL` comment of a script. */
export function sourceMappingUrlOf(text: string): string | null {
  const marker = "sourceMappingURL=";
  for (let at = text.lastIndexOf(marker); at >= 0; at = at === 0 ? -1 : text.lastIndexOf(marker, at - 1)) {
    const before = text.slice(Math.max(0, at - 4), at);
    if (!/\/[/*][#@] $/.test(before)) continue;
    const ref = /^[^\s*]+/.exec(text.slice(at + marker.length));
    return ref ? ref[0] : null;
  }
  return null;
}

/** The text of a `data:` URL (base64 or percent-encoded), or null when it is not one. */
export function textOfDataUrl(url: string): string | null {
  const comma = url.indexOf(",");
  if (!url.startsWith("data:") || comma < 0) return null;
  const body = url.slice(comma + 1);
  try {
    if (!/;base64$/i.test(url.slice(0, comma))) return decodeURIComponent(body);
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** The code of the module version each decoded map came with. */
const codes = new WeakMap<DecodedSourceMap, string>();

/** The code of the module version `map` came with, when this loader loaded it. */
export function codeOf(map: DecodedSourceMap): string | undefined {
  return codes.get(map);
}

export function createMapLoader(fetchText?: FetchLike): MapLoader {
  const cache = new Map<string, Promise<DecodedSourceMap | null>>();
  const get = async (url: string): Promise<string | null> => {
    const doFetch = fetchText ?? (typeof fetch === "function" ? (fetch as unknown as FetchLike) : undefined);
    if (!doFetch) return null;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), MAP_TIMEOUT_MS) : null;
    try {
      const response = await doFetch(url, controller ? { signal: controller.signal } : undefined);
      if (!response.ok) return null;
      const declared = Number(response.headers?.get("content-length") ?? NaN);
      if (declared > MAX_MAP_BYTES) return null;
      const text = await response.text();
      return text.length > MAX_MAP_BYTES ? null : text;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };
  const read = async (url: string): Promise<DecodedSourceMap | null> => {
    try {
      // Only what a page can have loaded as a script from a server; `webpack-internal:` and the like have no map to fetch.
      if (!/^https?:\/\//i.test(url)) return null;
      const script = await get(url);
      if (script === null) return null;
      const ref = sourceMappingUrlOf(script);
      if (!ref) return null;
      const inline = textOfDataUrl(ref);
      if (ref.startsWith("data:") && inline === null) return null;
      const mapUrl = inline !== null ? url : new URL(ref, url).href;
      const json = inline ?? (await get(mapUrl));
      const map = json === null ? null : decodeSourceMap(json, mapUrl);
      // #1704: the code this map belongs to, for the check of its `jsxDEV` arguments (./arguments.ts).
      if (map) codes.set(map, script);
      return map;
    } catch {
      return null;
    }
  };
  const readMap = async (mapUrl: string): Promise<DecodedSourceMap | null> => {
    try {
      const json = await get(mapUrl);
      return json === null ? null : decodeSourceMap(json, mapUrl);
    } catch {
      return null;
    }
  };
  const mapCache = new Map<string, Promise<DecodedSourceMap | null>>();
  return {
    load(url) {
      let pending = cache.get(url);
      if (!pending) cache.set(url, (pending = read(url)));
      return pending;
    },
    loadMap(mapUrl) {
      let pending = mapCache.get(mapUrl);
      if (!pending) mapCache.set(mapUrl, (pending = readMap(mapUrl)));
      return pending;
    },
  };
}

const shared = createMapLoader();

/** The map of the script at exactly `url`, through the page's own `fetch`; one cached promise per URL. */
export function loadMapFor(url: string): Promise<DecodedSourceMap | null> {
  return shared.load(url);
}

/** Resolves once the page has loaded (at once where there is no page, or it has loaded already). */
export function pageLoaded(): Promise<void> {
  const doc = typeof document === "undefined" ? undefined : document;
  if (!doc || doc.readyState === "complete" || typeof window === "undefined") return Promise.resolve();
  return new Promise((resolve) => window.addEventListener("load", () => resolve(), { once: true }));
}
