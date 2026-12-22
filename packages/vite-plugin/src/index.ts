/**
 * @inspa/vite-plugin — stamps every JSX element with its source file, line
 * and component so the Inspa overlay can map clicks back to code.
 *
 * Setup is one line in `vite.config`:
 *   plugins: [react(), inspa()]
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createFilter, normalizePath, searchForWorkspaceRoot, type FilterPattern, type HtmlTagDescriptor, type Plugin } from "vite";
import { KIT_FILES, REACT_IMPORT, findKitDir, isDraftModule, isKitModule, kitMissingMessage } from "./kit.js";
import { importBare, moduleCode } from "./codegen.js";
import { previewDecision, previewLogLine } from "./preview-env.js";
import { stampJsx } from "./transform.js";
import { pluginRevStatement } from "@inspa/overlay/runtime-source/plugin-revs";
import { injectClientIntoHtml } from "./ssr-html.js";
import { watchTrailingChanges } from "./trailing-change.js";
import { HOT_UPDATE_MESSAGE, parseDataStates, PROTOCOL_VERSION, type DataStates } from "@inspa/overlay/protocol";
import { HOT_UPDATE_EVENT } from "@inspa/overlay/style-sync";
import {
  type ComponentHarnessOptions,
  HARNESS_MODULE,
  HARNESS_PATH,
  entryStyles,
  findCases,
  findComponentFile,
  harnessHtml,
  harnessModuleSource,
  jsxFiles,
  safeRelative,
  fallbackChildren,
  findUses,
  parseLibraryProps,
  parseLibraryState,
  singleHtml,
  singleModuleSource,
  SINGLE_MARKER,
  STATES_VIRTUAL_ID,
} from "./harness.js";
import {
  DRAFTS_DIR,
  FIRST_TAKE,
  isPrototypeTake,
  PROTOTYPE_TAKE,
  PROTO_MODULE,
  PROTO_PATH,
  isPrototypeSlug,
  prototypeExists,
  prototypeFile,
  prototypeHtml,
  prototypeModuleSource,
  prototypeSlugFromPath,
} from "./prototype.js";
import { PROPOSAL_MODULE, isProposalName, proposalExists, proposalHtml, proposalModuleFile, proposalModuleSource, proposalNameFromPath } from "./proposal.js";

export {
  DRAFTS_DIR,
  PROTOTYPE_TAKE,
  PROTO_PATH,
  PROTO_MODULE,
  isPrototypeSlug,
  isPrototypeTake,
  listPrototypes,
  prototypeFile,
  prototypeSlug,
  prototypeModuleSource,
} from "./prototype.js";
export type { PrototypeModuleInfo } from "./prototype.js";
export { PROPOSAL_PATH, PROPOSAL_MODULE, isProposalName, proposalFolder, proposalModuleFile, proposalModuleSource } from "./proposal.js";
export type { ProposalModuleInfo } from "./proposal.js";
export { stampJsx, SRC_ATTR, COMPONENT_ATTR, USAGE_ATTR } from "./transform.js";
export type { StampOptions, StampResult } from "./transform.js";
export * from "./overlay/protocol.js";
export {
  HARNESS_PATH,
  HARNESS_MODULE,
  MAX_CASES,
  casesInSource,
  distinctCases,
  caseLabel,
  entryStyles,
  exportsName,
  findCases,
  findComponentFile,
  harnessModuleSource,
  LIBRARY_MESSAGE,
  parseLibraryProps,
  parseLibraryState,
  singleModuleSource,
} from "./harness.js";
export type { ComponentHarnessOptions, HarnessCase, LibraryState } from "./harness.js";
export { KIT_DIR_ENV, KIT_FILES, findKitDir } from "./kit.js";

/** URL the overlay client is served from in dev / preview builds (injected into index.html). */
export const CLIENT_URL = "/@inspa/client";
/** Import this from app code or another plugin to load the Inspa client explicitly. */
export const CLIENT_VIRTUAL_ID = "virtual:inspa/client";
const RESOLVED_CLIENT_ID = "\0inspa:client";
const RESOLVED_HARNESS_PREFIX = "\0inspa:harness";
const RESOLVED_PROTO_PREFIX = "\0inspa:proto";
const RESOLVED_PROPOSAL_PREFIX = "\0inspa:proposal";
/** The hover/select overlay (@inspa/overlay's client), imported by the client module. */
export const OVERLAY_VIRTUAL_ID = "virtual:inspa/overlay";
/** Waits for React to hydrate `document` before the overlay adds its layer (@inspa/overlay's hydration.ts, #1630). */
export const HYDRATION_VIRTUAL_ID = "virtual:inspa/hydration";

/**
 * Absolute path of the overlay client, in @inspa/overlay (#140): its `dist/client.js` when built, the `.ts` source in a
 * workspace without a build.
 */
export function overlayEntry(): string {
  const dir = path.dirname(createRequire(import.meta.url).resolve("@inspa/overlay/package.json"));
  const js = path.join(dir, "dist", "client.js");
  return existsSync(js) ? js : path.join(dir, "src", "client.ts");
}

/** The file name of the overlay bundled into one module, next to `client.js` (@inspa/overlay's scripts/build-dist.mjs). */
export const OVERLAY_BUNDLE = "client.bundle.js";

/**
 * The module the client imports the overlay from: the one-file bundle the build makes (OVERLAY_BUNDLE) when it is
 * there, else `overlayEntry()`. Every screen on the canvas is its own page: one request for the overlay per page
 * instead of one per overlay module (~90; 1,472 requests for 16 screens).
 */
export function overlayModule(entry = overlayEntry()): string {
  const bundle = entry.replace(/client\.js$/, OVERLAY_BUNDLE);
  return bundle !== entry && existsSync(bundle) ? bundle : entry;
}

/** What the dev server transforms as it starts (`server.warmup.clientFiles`): the app's page and the overlay. */
export function warmupFiles(overlay = overlayModule()): string[] {
  return ["./index.html", normalizePath(overlay)];
}

export interface InspaPluginOptions {
  /**
   * Force the plugin on or off. When unset: on for `vite serve`; for `vite build`, on only in preview mode
   * (see `preview`).
   */
  enabled?: boolean;
  /**
   * Preview mode: stamp production builds and bundle the overlay. Opt-in only: `true` turns it on, `false` off;
   * when unset, env `INSPA_PREVIEW=1` / `0` decides, else off. Inspa no longer hosts whole apps and no longer turns it on in
   * Vercel, Netlify or Render preview builds (https://inspa.app/docs/no-project-hosting.html).
   */
  preview?: boolean;
  /** Files to transform. Default: `.jsx` / `.tsx`. */
  include?: FilterPattern;
  /** Files to skip. Default: anything in `node_modules`. */
  exclude?: FilterPattern;
  /** Add `data-inspa-usage` to composite elements (`<Button>`). Default true. */
  stampComposites?: boolean;
  /**
   * Module specifier imported by the injected client (e.g. the overlay
   * package). Default: none; the client only publishes `window.__INSPA__`.
   */
  client?: string;
  /** Inject the client `<script>` into index.html. Default true. */
  injectClient?: boolean;
  /** Install the hover/select overlay (outline, label, postMessage to the Inspa UI). Default true. */
  overlay?: boolean;
  /**
   * Isolated component view (#211): the dev-only page `/__inspa/component?name=X`
   * that the Components tab opens on the canvas. `wrapper` wraps each cell in the
   * app's providers; `styles` overrides the global CSS (default: the `.css` imports
   * of the entry module). `false` turns the page off. Never served by `vite build`
   * or `vite preview`. The same wrapper and styles apply to prototype screens (#332),
   * served at `/__inspa/proto/<slug>` from `inspa/drafts/<slug>/A.tsx` (#28).
   */
  componentHarness?: ComponentHarnessOptions | false;
  /**
   * Data states (#291): the states your app renders from a URL query parameter, e.g.
   * `{ query: "state", values: ["empty", "error"] }` when `?state=empty` shows the
   * empty state. The Inspector's States row then offers Live plus each value and
   * reloads the canvas with that parameter. Unset: no Data section.
   */
  dataStates?: DataStates;
  /**
   * The folder of inspa's bundled @inspa/kit (#653), whose `wireframe.js` and `wireframe.css` drafts get for
   * `@inspa/kit/wireframe` and `@inspa/kit/wireframe.css`. Default: env `INSPA_KIT_DIR`, else `@inspa/kit` as the
   * plugin resolves it (see ./kit.ts).
   */
  kitDir?: string;
}

export { previewDecision, previewLogLine } from "./preview-env.js";
export type { PreviewDecision } from "./preview-env.js";

/** Is this build in preview mode by its environment: `INSPA_PREVIEW=1`, `./preview-env.ts`? */
export function isPreviewEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return previewDecision(env).on;
}

/** Project-root-relative POSIX path for a module id (strips Vite query strings). */
export function toRelativePath(id: string, root: string, pathImpl: path.PlatformPath = path): string {
  const file = id.split("?")[0]!;
  return pathImpl.relative(root, file).replace(/\\/g, "/");
}

/** Source of the client module. `root` is only included in dev, so preview deploys don't leak local paths. */
export function clientModuleSource(info: { root?: string; client?: string; overlay?: boolean; dataStates?: DataStates }): string {
  const dataStates = parseDataStates(info.dataStates);
  const meta = JSON.stringify({
    version: 1,
    ...(info.root ? { root: normalizePath(info.root) } : {}),
    ...(dataStates ? { dataStates } : {}),
  });
  const head = info.client ? importBare(info.client) : "";
  if (!info.overlay) {
    return (
      head +
      moduleCode`
        const meta = ${meta};
        if (typeof window !== "undefined") window.__INSPA__ = meta;
        export default meta;
      `
    );
  }
  return (
    head +
    moduleCode`
      import { installOverlay } from ${JSON.stringify(OVERLAY_VIRTUAL_ID)};
      import { keepLayerOutUntilHydrated } from ${JSON.stringify(HYDRATION_VIRTUAL_ID)};
      const meta = ${meta};
      if (typeof window !== "undefined") window.__INSPA__ = meta;
      // Installed at once (its request-state hooks must be in place before the app's first fetch), but
      // its layer goes into <html> only after React has hydrated a server-rendered document: there it
      // would make React 18 throw the server HTML away (#1630). An app rendered into a <div> waits for nothing.
      if (typeof window !== "undefined") { installOverlay(); keepLayerOutUntilHydrated(window); }
      // Hot reload (#1363): tell the overlay when Vite has applied an update, so it can check the inline
      // styles React patched in place (overlay/style-sync.ts). "import.meta.hot" only exists on the dev server.
      if (import.meta.hot) import.meta.hot.on("vite:afterUpdate", () => window.dispatchEvent(new Event(${JSON.stringify(HOT_UPDATE_EVENT)})));
      // Timing (#1372): tell the Inspa UI (the parent frame) when a hot update has been applied.
      if (typeof window !== "undefined" && window.parent !== window && import.meta.hot) {
        import.meta.hot.on("vite:afterUpdate", () => {
          try { window.parent.postMessage({ type: ${JSON.stringify(HOT_UPDATE_MESSAGE)}, version: ${PROTOCOL_VERSION} }, "*"); } catch {}
        });
      }
      export default meta;
    `
  );
}

/**
 * Inspa's scratch folder in the project, which the dev server must not watch (see the plugin's `config`). The project's
 * own only: a design runs from a folder inside another project's `.inspa/`, and its files are the app.
 */
const inScratch = (projectRoot: string) => {
  const scratch = `${normalizePath(path.join(projectRoot, ".inspa"))}/`;
  return (file: string) => `${normalizePath(file)}/`.startsWith(scratch);
};

export default function inspa(options: InspaPluginOptions = {}): Plugin {
  let enabled = options.enabled ?? false;
  let root = process.cwd();
  let isServe = true;
  /** inspa's bundled @inspa/kit (./kit.ts), found when the dev server is configured. */
  let kitDir: string | undefined;
  /** The component harness only exists on the dev server, and only with the plugin on. */
  const harnessOn = () => enabled && isServe && options.componentHarness !== false;
  if (options.dataStates && !parseDataStates(options.dataStates)) {
    console.warn('[inspa] dataStates ignored: expected { query: "state", values: ["empty", "error"] } (letters, digits, _ . - only).');
  }
  const filter = createFilter(options.include ?? /\.[jt]sx$/, options.exclude ?? /[\\/]node_modules[\\/]/);

  return {
    name: "inspa",
    enforce: "pre",

    // Inspa's scratch folder (`.inspa/`: the options' git worktrees, screenshots, the session) is not the app. Each
    // option's worktree is a whole copy of the project in there, and the dev server saw it as the app's own files:
    // making options reloaded every page of the app ("changed tsconfig file detected … forcing full-reload"), the
    // screen being edited and every screen on the canvas going white.
    // Load perf: the dev server transforms the app (its index.html and every module it imports) and the overlay as it
    // starts (`server.warmup`), so the first screens on the canvas do not each wait for it. A project's own warmup list
    // is kept (Vite adds the two lists together).
    // The wireframe kit (#653) is served to drafts from inspa's own copy, outside the project: the dev server may read
    // its folder. Setting `server.fs.allow` turns Vite's default (the workspace root) off, so that is kept too unless
    // the project set its own list (which Vite then adds ours to).
    config(config, env) {
      if (env.command !== "serve") return;
      const projectRoot = config.root ? path.resolve(config.root) : process.cwd();
      const server = { watch: { ignored: [inScratch(projectRoot)] }, warmup: { clientFiles: warmupFiles() } };
      kitDir = options.enabled === false || options.componentHarness === false ? undefined : findKitDir(options.kitDir);
      if (!kitDir) return { server };
      const allow = config.server?.fs?.allow ? [kitDir] : [searchForWorkspaceRoot(projectRoot), kitDir];
      return { server: { ...server, fs: { allow } } };
    },

    configResolved(config) {
      root = config.root;
      isServe = config.command === "serve";
      if (options.enabled === undefined) {
        if (config.command === "serve") enabled = true;
        else {
          const decision = previewDecision(process.env, options.preview);
          enabled = decision.on;
          // One line in the build log (#1666): on, why, and how to turn it off.
          if (decision.on) config.logger?.info(previewLogLine(decision));
        }
      }
    },

    configureServer(server) {
      // #109: a change the watcher's throttle drops (a second write within 50 ms) still hot-reloads (./trailing-change.ts).
      if (enabled) {
        const stopTrailing = watchTrailingChanges(server.watcher);
        server.httpServer?.once("close", stopTrailing);
      }
      // Server-rendered pages (#1631): React Router 7, Remix and the like render the document
      // themselves and never call transformIndexHtml, so the client tag is put into their HTML here.
      if (enabled && options.injectClient !== false) {
        const tag = `<script type="module" src="${server.config.base.replace(/\/$/, "")}${CLIENT_URL}"></script>`;
        let warned = false;
        server.middlewares.use((req, res, next) => {
          injectClientIntoHtml(req, res, tag, [CLIENT_URL, SINGLE_MARKER], ({ directive, why, fix }) => {
            if (warned) return;
            warned = true;
            server.config.logger.warn(
              `[inspa] ${req.url ?? "/"}: the page's Content-Security-Policy would block the Inspa overlay (${CLIENT_URL}), so it is not added and nothing is selectable. ` +
                `Its ${directive} directive: ${why}. In development, ${fix}.`,
            );
          });
          next();
        });
      }
      if (!harnessOn()) return;
      // Drafts (#28) are in the committed `inspa/drafts/`, inside Vite's watcher like app code, so an agent edit of a
      // prototype or a proposal hot-reloads it with no watcher of our own.
      // Prototype screens (#332): `/__inspa/proto/<slug>` renders `inspa/drafts/<slug>/A.tsx`, `?take=B` its `B.tsx` (#138).
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const slug = prototypeSlugFromPath(url.pathname);
        if (slug === null) return next();
        const take = url.searchParams.get("take") ?? FIRST_TAKE;
        if (!isPrototypeSlug(slug) || !prototypeExists(root, slug, take)) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(
            take === FIRST_TAKE
              ? `No prototype "${slug}" in ${DRAFTS_DIR} (expected ${PROTO_PATH}/<slug> for ${DRAFTS_DIR}/<slug>/${PROTOTYPE_TAKE}).`
              : `No take "${take}" of prototype "${slug}" in ${DRAFTS_DIR} (expected ${PROTO_PATH}/<slug>?take=<A to Z> for ${DRAFTS_DIR}/<slug>/<take>.tsx).`,
          );
          return;
        }
        server.transformIndexHtml(req.url ?? PROTO_PATH, prototypeHtml(slug, take), req.originalUrl).then((html) => {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(html);
        }, next);
      });
      // Component proposals: `/__inspa/proposal/<Name>` renders `inspa/drafts/<kebab>/<Name>.tsx` once per variant (./proposal.ts).
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const name = proposalNameFromPath(url.pathname);
        if (name === null) return next();
        if (!isProposalName(name) || !proposalExists(root, name)) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(`No proposal "${name}" in ${DRAFTS_DIR}.`);
          return;
        }
        server.transformIndexHtml(req.url ?? "/", proposalHtml(name), req.originalUrl).then((html) => {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(html);
        }, next);
      });
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname !== HARNESS_PATH && url.pathname !== `${HARNESS_PATH}/`) return next();
        const name = url.searchParams.get("name") ?? "";
        if (!/^[A-Za-z_$][\w$]*$/.test(name)) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end("Usage: /__inspa/component?name=ComponentName[&file=src/components/Button.tsx]");
          return;
        }
        const q = new URLSearchParams({ name });
        const file = url.searchParams.get("file");
        if (file) q.set("file", file);
        // Component library (#338): one instance with these props, in this state.
        const single = url.searchParams.get("single") === "1";
        if (single) {
          q.set("single", "1");
          const props = url.searchParams.get("props");
          if (props) q.set("props", props);
          const state = parseLibraryState(url.searchParams.get("state"));
          if (state) q.set("state", state);
        }
        q.set("t", String(Date.now())); // a fresh module per page load, so new call sites show up
        const html = single ? singleHtml(name, q.toString()) : harnessHtml(name, q.toString());
        server.transformIndexHtml(req.url ?? HARNESS_PATH, html, req.originalUrl).then((html) => {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(html);
        }, next);
      });
    },

    // Synchronous except for the kit's React (a promise from `this.resolve`), so the virtual ids below stay synchronous.
    resolveId(id, importer) {
      // The wireframe kit in drafts (#653): its two specifiers from a draft go to inspa's copy, and the React the kit
      // imports is the app's own (resolved as if the app's root imported it), never a second copy.
      if (harnessOn() && id in KIT_FILES && isDraftModule(importer, root)) {
        if (!kitDir) this.error(kitMissingMessage(id));
        return path.join(kitDir, KIT_FILES[id]!);
      }
      if (kitDir && harnessOn() && REACT_IMPORT.test(id) && isKitModule(importer, kitDir)) {
        return this.resolve(id, path.join(root, "index.html"), { skipSelf: true });
      }
      if (id === CLIENT_VIRTUAL_ID || id === CLIENT_URL) return RESOLVED_CLIENT_ID;
      if (id.startsWith(`${HARNESS_MODULE}?`)) return harnessOn() ? RESOLVED_HARNESS_PREFIX + id.slice(HARNESS_MODULE.length) : null;
      if (id.startsWith(`${PROTO_MODULE}?`)) return harnessOn() ? RESOLVED_PROTO_PREFIX + id.slice(PROTO_MODULE.length) : null;
      if (id.startsWith(`${PROPOSAL_MODULE}?`)) return harnessOn() ? RESOLVED_PROPOSAL_PREFIX + id.slice(PROPOSAL_MODULE.length) : null;
      if (id === OVERLAY_VIRTUAL_ID) return overlayModule();
      if (id === HYDRATION_VIRTUAL_ID) return overlayEntry().replace(/client\.(js|ts)$/, "hydration.$1");
      if (id === STATES_VIRTUAL_ID) return harnessOn() ? overlayEntry().replace(/client\.(js|ts)$/, "states.$1") : null;
      return null;
    },

    load(id) {
      if (id.startsWith(`${RESOLVED_PROPOSAL_PREFIX}?`)) {
        if (!harnessOn()) return null;
        const name = new URLSearchParams(id.slice(RESOLVED_PROPOSAL_PREFIX.length + 1)).get("name") ?? "";
        if (!isProposalName(name)) return null;
        const harness = options.componentHarness || {};
        const styles = (harness.styles ?? entryStyles(root)).map((s) => safeRelative(root, s)).filter((s): s is string => !!s);
        const wrapper = safeRelative(root, harness.wrapper);
        const file = proposalExists(root, name) ? proposalModuleFile(name) : undefined;
        return proposalModuleSource({ name, ...(file ? { file } : {}), styles, ...(wrapper ? { wrapper } : {}) });
      }
      if (id.startsWith(`${RESOLVED_PROTO_PREFIX}?`)) {
        if (!harnessOn()) return null;
        const q = new URLSearchParams(id.slice(RESOLVED_PROTO_PREFIX.length + 1));
        const slug = q.get("slug") ?? "";
        const take = q.get("take") ?? FIRST_TAKE;
        if (!isPrototypeSlug(slug) || !isPrototypeTake(take)) return null;
        const harness = options.componentHarness || {};
        const styles = (harness.styles ?? entryStyles(root)).map((s) => safeRelative(root, s)).filter((s): s is string => !!s);
        const wrapper = safeRelative(root, harness.wrapper);
        return prototypeModuleSource({
          slug,
          ...(prototypeExists(root, slug, take) ? { file: prototypeFile(slug, take) } : {}),
          styles,
          ...(wrapper ? { wrapper } : {}),
        });
      }
      if (id.startsWith(`${RESOLVED_HARNESS_PREFIX}?`)) {
        if (!harnessOn()) return null;
        const q = new URLSearchParams(id.slice(RESOLVED_HARNESS_PREFIX.length + 1));
        const name = q.get("name") ?? "";
        const harness = options.componentHarness || {};
        const files = jsxFiles(root);
        const file = safeRelative(root, q.get("file")) ?? findComponentFile(root, name, files);
        const styles = (harness.styles ?? entryStyles(root)).map((s) => safeRelative(root, s)).filter((s): s is string => !!s);
        const wrapper = safeRelative(root, harness.wrapper);
        if (harness.wrapper && !wrapper) this.warn(`componentHarness.wrapper not found: ${harness.wrapper}`);
        if (q.get("single") === "1") {
          const children = fallbackChildren(findUses(root, name, files));
          const state = parseLibraryState(q.get("state"));
          return singleModuleSource({
            name,
            ...(file ? { file } : {}),
            props: parseLibraryProps(q.get("props")),
            ...(state ? { state } : {}),
            ...(children !== undefined ? { children } : {}),
            styles,
            ...(wrapper ? { wrapper } : {}),
          });
        }
        return harnessModuleSource({
          name,
          ...(file ? { file } : {}),
          cases: findCases(root, name, files),
          styles,
          ...(wrapper ? { wrapper } : {}),
        });
      }
      if (id !== RESOLVED_CLIENT_ID) return null;
      return clientModuleSource({
        root: isServe ? root : undefined,
        client: enabled ? options.client : undefined,
        overlay: enabled && options.overlay !== false,
        ...(options.dataStates ? { dataStates: options.dataStates } : {}),
      });
    },

    // `pre` so Vite bundles the injected script in preview builds instead of
    // leaving a dev-only URL in the HTML.
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        if (!enabled || options.injectClient === false) return;
        // The library's single render (#338) is a plain preview: no overlay in it.
        if (html.includes(SINGLE_MARKER)) return;
        const tag: HtmlTagDescriptor = {
          tag: "script",
          attrs: { type: "module", src: CLIENT_URL },
          injectTo: "head",
        };
        return [tag];
      },
    },

    transform(code, id) {
      if (!enabled || id.startsWith("\0") || !filter(id)) return null;
      const file = id.split("?")[0]!;
      const rel = toRelativePath(file, root);
      const fallback = path.basename(file).replace(/\.[^.]+$/, "");
      const result = stampJsx(code, rel, fallback, {
        stampComposites: options.stampComposites,
        sourceFile: file,
      });
      if (!result) return null;
      // #1586, #1754: on the dev server, the module records which text of its file the page runs, and the mark of each element it stamped.
      return { code: isServe ? result.code + pluginRevStatement(rel, code, result.stamped) : result.code, map: result.map };
    },
  };
}

export { inspa };
