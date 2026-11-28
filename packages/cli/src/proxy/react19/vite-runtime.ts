/**
 * The one module the local proxy answers itself on a Vite dev server (#1422):
 * `/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=<hash>`, Vite's pre-bundled
 * `react/jsx-dev-runtime`.
 *
 * App modules copy `jsxDEV` into a `const` when they load, so it has to be wrapped before the
 * first of them runs. The proxy answers the module's URL with three lines that import the real
 * module (the same URL plus a marker), hand its exports to the capture the early script installed
 * (./early.ts), and export them again. The request with the marker goes to the dev server with
 * the marker taken off, and its response passes through like any other.
 *
 * Every other request is none of this file's business.
 */

/** Added to the query of the wrapper's own import; the proxy strips it before forwarding. */
export const RAW_MARKER = "inspa-raw";

/** Vite's name for the pre-bundled `react/jsx-dev-runtime`, under any base and cache folder. */
const RUNTIME_PATH_END = "/deps/react_jsx-dev-runtime.js";

export type ViteRuntimeRequest =
  /** Answer with `wrapperModule(raw)`. */
  | { kind: "wrap"; raw: string }
  /** The wrapper's own import: forward this URL (the marker is gone) and pass the response through. */
  | { kind: "raw"; forward: string };

/** What to do with a request for `url` (path and query as sent), or null when it is not the runtime module. */
export function viteRuntimeRequest(url: string): ViteRuntimeRequest | null {
  const at = url.indexOf("?");
  const pathname = at < 0 ? url : url.slice(0, at);
  if (!pathname.endsWith(RUNTIME_PATH_END)) return null;
  const params = at < 0 || at === url.length - 1 ? [] : url.slice(at + 1).split("&");
  if (params.includes(RAW_MARKER)) {
    const rest = params.filter((param) => param !== RAW_MARKER);
    return { kind: "raw", forward: rest.length ? `${pathname}?${rest.join("&")}` : pathname };
  }
  return { kind: "wrap", raw: `${pathname}?${[...params, RAW_MARKER].join("&")}` };
}

/**
 * The module served in place of the runtime. Without the capture in the page (no early script ran)
 * it only re-exports. Vite's pre-bundled CommonJS modules have one export, `default`; `export *`
 * keeps any named ones a later Vite adds.
 */
export function wrapperModule(raw: string): string {
  const from = JSON.stringify(raw);
  return [
    `import runtime from ${from};`,
    `globalThis.__INSPA_R19__?.wrap(runtime, "vite");`,
    `export default runtime;`,
    `export * from ${from};`,
    ``,
  ].join("\n");
}
