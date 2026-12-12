"use client";
/**
 * @inspa/next/client (built to `dist/overlay-client.js`) — loads the Inspa overlay (hover/select, postMessage to the Inspa UI) in a
 * Next.js app, in development only.
 *
 *   // app/layout.tsx (App Router)            // pages/_app.tsx (Pages Router)
 *   import { InspaScript } from "@inspa/next/client";
 *   <body>{children}<InspaScript /></body>   <><Component {...pageProps} /><InspaScript /></>
 *
 * or, with no component, from `instrumentation-client.ts` (Next >= 15.3):
 *
 *   import { loadInspaOverlay } from "@inspa/next/client";
 *   loadInspaOverlay();
 *
 * In production `process.env.NODE_ENV` is inlined as "production" by Next and `process.env.INSPA_PREVIEW_BUILD`
 * as "0" by `withInspa`, so the dynamic import below is dead code and the overlay never reaches the bundle
 * (checked with `next build`, webpack and Turbopack). In a preview-mode build (opt-in: `INSPA_PREVIEW=1` or
 * `preview: true`) `withInspa` inlines "1" instead, and the overlay loads as in dev.
 * In dev the overlay module is imported once per page (the same `@inspa/vite-plugin/overlay` the Vite
 * plugin injects), so clicks post the same `inspa:*` protocol messages to the Inspa UI.
 *
 * This file must not be named `client.*` (or live under `pages/` or `shared/lib/`): Next finds its own
 * runtime with unanchored path patterns such as `next/dist/client`, which `@inspa/next/dist/client.js`
 * also matched. Next 14 then compiled it to CommonJS inside an ES module and the page threw
 * `exports is not defined` (#1613). `test/package-paths.test.ts` guards the published paths.
 */
// No `react` import, on purpose: see `InspaScript` below.
import { fireHotUpdateOnFastRefresh } from "./fast-refresh.js";

/** Metadata the overlay reads from `window.__INSPA__` (the Vite plugin's client module sets the same). */
export interface InspaMeta {
  version: 1;
  root?: string;
}

export interface LoadOverlayOptions {
  /** Load the overlay. Default: in development, and in a preview-mode production build. */
  dev?: boolean;
  /** Project root published as `window.__INSPA__.root`. Default: `process.env.INSPA_ROOT` (set by `withInspa` in dev). */
  root?: string;
  /** Imports the overlay module (tests replace it). */
  importOverlay?: () => Promise<{ installOverlay: () => unknown }>;
}

let loading: Promise<boolean> | null = null;

// A constant condition on the inlined NODE_ENV, so production bundlers drop the import (and its chunk) entirely.
// `INSPA_PREVIEW_BUILD` is inlined by `withInspa` ("1" in a preview-mode build, "0" in other production builds).
const importRealOverlay: LoadOverlayOptions["importOverlay"] | null =
  process.env.NODE_ENV === "production" && process.env.INSPA_PREVIEW_BUILD !== "1" ? null : () => import("@inspa/vite-plugin/overlay");

function isDev(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.INSPA_PREVIEW_BUILD === "1";
}

function defaultRoot(): string | undefined {
  // Inlined by Next from `withInspa`'s `env` in dev; undefined otherwise.
  const root = process.env.INSPA_ROOT;
  return root ? root : undefined;
}

/**
 * Load and install the overlay once. Resolves `true` once installed, `false` when skipped (production, or
 * no `window`, e.g. during server rendering). Calling it again returns the same promise.
 */
export function loadInspaOverlay(options: LoadOverlayOptions = {}): Promise<boolean> {
  if (!(options.dev ?? isDev()) || typeof window === "undefined") return Promise.resolve(false);
  if (loading) return loading;
  const win = window as unknown as { __INSPA__?: InspaMeta };
  const root = options.root ?? defaultRoot();
  win.__INSPA__ ??= { version: 1, ...(root ? { root } : {}) };
  const importOverlay = options.importOverlay ?? importRealOverlay;
  if (!importOverlay) return Promise.resolve(false);
  loading = importOverlay().then(
    (mod) => {
      mod.installOverlay();
      // FR-8 (#950): a Fast Refresh is a hot update, so the overlay posts a crash the new code throws again.
      fireHotUpdateOnFastRefresh(window);
      return true;
    },
    (err: unknown) => {
      loading = null; // let a later mount retry (e.g. after a dev-server hiccup)
      console.error("[inspa] could not load the overlay:", err);
      return false;
    },
  );
  return loading;
}

/** Forget the loaded state (tests only; the overlay itself stays installed on the window). */
export function resetInspaOverlayForTests(): void {
  loading = null;
}

export interface InspaScriptProps {
  /** Same as `loadInspaOverlay`'s `dev`. */
  dev?: boolean;
  /** Same as `loadInspaOverlay`'s `root`. */
  root?: string;
}

/**
 * The component, written as a class that React recognises by `prototype.isReactComponent` rather than
 * one that extends `React.Component` or calls a hook, so this module imports nothing from `react`.
 * When `@inspa/next` is installed from a folder (`npm install -D <checkout>/packages/next`, `npm link`,
 * a workspace link) the bundler follows the symlink and would resolve `react` from beside the real
 * folder: a second copy of React, and `useEffect` then fails with "Invalid hook call" and takes the
 * app's page down with it (#1613). With no import there is nothing to resolve twice.
 */
class InspaScriptComponent {
  static displayName = "InspaScript";
  props: InspaScriptProps;

  constructor(props: InspaScriptProps) {
    this.props = props;
  }

  /** After mount (so after hydration), and again if `dev` or `root` change; loading happens once per page. */
  componentDidMount(): void {
    const { dev, root } = this.props;
    if (!(dev ?? isDev())) return;
    const options: LoadOverlayOptions = {};
    if (dev !== undefined) options.dev = dev;
    if (root !== undefined) options.root = root;
    void loadInspaOverlay(options);
  }

  componentDidUpdate(prev: InspaScriptProps): void {
    if (prev.dev !== this.props.dev || prev.root !== this.props.root) this.componentDidMount();
  }

  render(): null {
    return null;
  }
}
// What `React.Component.prototype` carries: how React tells a class from a function component.
(InspaScriptComponent.prototype as unknown as { isReactComponent: object }).isReactComponent = {};

/**
 * Renders nothing. In development (and in a preview-mode build), loads the Inspa overlay after hydration (once per page, however
 * many times it mounts). Put it once in `app/layout.tsx` or `pages/_app.tsx`.
 */
export const InspaScript = InspaScriptComponent as unknown as (props: InspaScriptProps) => null;

export default InspaScript;
