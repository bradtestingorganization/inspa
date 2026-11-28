/**
 * @inspa/vite-plugin — stamps every JSX element with its source file, line
 * and component so the Inspa overlay can map clicks back to code.
 *
 * Setup is one line in `vite.config`:
 *   plugins: [react(), inspa()]
 */
import { existsSync, watch } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createFilter, normalizePath, type FilterPattern, type HtmlTagDescriptor, type Plugin } from "vite";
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
  PROTOTYPES_DIR,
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
  PROTOTYPES_DIR,
  PROTO_PATH,
  PROTO_MODULE,
  isPrototypeSlug,
  listPrototypes,
  prototypeFile,
  prototypeSlug,
  prototypeModuleSource,
} from "./prototype.js";
export type { PrototypeModuleInfo } from "./prototype.js";
export { PROPOSALS_DIR, PROPOSAL_PATH, PROPOSAL_MODULE, isProposalName, proposalModuleSource } from "./proposal.js";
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
   * served at `/__inspa/proto/<slug>` from `.inspa/prototypes/<slug>.tsx`.
   */
  componentHarness?: ComponentHarnessOptions | false;
  /**
   * Data states (#291): the states your app renders from a URL query parameter, e.g.
   * `{ query: "state", values: ["empty", "error"] }` when `?state=empty` shows the
   * empty state. The Inspector's States row then offers Live plus each value and
   * reloads the canvas with that parameter. Unset: no Data section.
   */
  dataStates?: DataStates;
}

export { previewDecision, previewLogLine } from "./preview-env.js";
export type { PreviewDecision } from "./preview-env.js";

/** Is this build in preview mode by its environment: `INSPA_PREVIEW=1` (or its pre-rename name), `./preview-env.ts`? */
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

/** Inspa's scratch folder in the project, which the dev server must not watch (see the plugin's `config`). */
const INSPA_SCRATCH_GLOB = "**/.inspa/**";

export default function inspa(options: InspaPluginOptions = {}): Plugin {
  let enabled = options.enabled ?? false;
  let root = process.cwd();
  let isServe = true;
  /** The component harness only exists on the dev server, and only with the plugin on. */
  const harnessOn = () => enabled && isServe && options.componentHarness !== false;
  if (options.dataStates && !parseDataStates(options.dataStates)) {
    console.warn(
      '[inspa] dataStates ignored: expected { query: "state", values: ["empty", "error"] } (letters, digits, _ . - only).',
    );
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
    config(_config, env) {
      if (env.command !== "serve") return;
      return { server: { watch: { ignored: [INSPA_SCRATCH_GLOB] }, warmup: { clientFiles: warmupFiles() } } };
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
      // `.inspa/` is outside Vite's watcher (see `config`), so an agent edit of a prototype would never hot-reload its
      // screen: watch just `.inspa/prototypes` here and reload the changed module.
      let protoWatching = false;
      const watchPrototypes = () => {
        const dir = path.join(root, PROTOTYPES_DIR);
        if (protoWatching || !existsSync(dir)) return;
        protoWatching = true;
        const timers = new Map<string, ReturnType<typeof setTimeout>>();
        try {
          const w = watch(dir, (_event, name) => {
            if (!name || !name.endsWith(".tsx")) return;
            clearTimeout(timers.get(name));
            timers.set(
              name,
              setTimeout(() => {
                const file = normalizePath(path.join(dir, name));
                const mods = [...(server.moduleGraph.getModulesByFile(file) ?? [])];
                for (const m of mods) void server.reloadModule(m).catch(() => undefined);
              }, 50),
            );
          });
          w.on("error", () => undefined);
          server.httpServer?.once("close", () => {
            w.close();
            for (const t of timers.values()) clearTimeout(t);
          });
        } catch {
          protoWatching = false;
        }
      };
      watchPrototypes();
      // Prototype screens (#332): `/__inspa/proto/<slug>` renders `.inspa/prototypes/<slug>.tsx`.
      server.middlewares.use((req, res, next) => {
        watchPrototypes();
        const url = new URL(req.url ?? "/", "http://localhost");
        const slug = prototypeSlugFromPath(url.pathname);
        if (slug === null) return next();
        if (!isPrototypeSlug(slug) || !prototypeExists(root, slug)) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(`No prototype "${slug}" in .inspa/prototypes (expected ${PROTO_PATH}/<slug> for .inspa/prototypes/<slug>.tsx).`);
          return;
        }
        server.transformIndexHtml(req.url ?? PROTO_PATH, prototypeHtml(slug), req.originalUrl).then((html) => {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(html);
        }, next);
      });
      // Component proposals: `/__inspa/proposal/<Name>` renders `.inspa/proposals/<Name>.tsx` once per variant (./proposal.ts).
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const name = proposalNameFromPath(url.pathname);
        if (name === null) return next();
        if (!isProposalName(name) || !proposalExists(root, name)) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(`No proposal "${name}" in .inspa/proposals.`);
          return;
        }
        // `.inspa/` is outside the watcher, so an agent edit of the proposal never invalidates its module: drop it on each
        // load of the sheet, so a reloaded sheet shows the file as it is now.
        for (const m of server.moduleGraph.getModulesByFile(path.join(root, proposalModuleFile(name)).replace(/\\/g, "/")) ?? []) server.moduleGraph.invalidateModule(m);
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
        server
          .transformIndexHtml(req.url ?? HARNESS_PATH, html, req.originalUrl)
          .then((html) => {
            res.statusCode = 200;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(html);
          }, next);
      });
    },

    resolveId(id) {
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
        return proposalModuleSource({ name, ...(proposalExists(root, name) ? { file: proposalModuleFile(name) } : {}), styles, ...(wrapper ? { wrapper } : {}) });
      }
      if (id.startsWith(`${RESOLVED_PROTO_PREFIX}?`)) {
        if (!harnessOn()) return null;
        const slug = new URLSearchParams(id.slice(RESOLVED_PROTO_PREFIX.length + 1)).get("slug") ?? "";
        if (!isPrototypeSlug(slug)) return null;
        const harness = options.componentHarness || {};
        const styles = (harness.styles ?? entryStyles(root)).map((s) => safeRelative(root, s)).filter((s): s is string => !!s);
        const wrapper = safeRelative(root, harness.wrapper);
        return prototypeModuleSource({
          slug,
          ...(prototypeExists(root, slug) ? { file: prototypeFile(slug) } : {}),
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
