/**
 * The component catalog as the UI sees it (`GET /api/components`, #210). Mirrors
 * `CatalogComponent` / `ComponentDetail` in @inspa/core (the UI doesn't import core).
 */
export interface CatalogProp {
  name: string;
  type: string;
  optional: boolean;
  values?: string[];
  default?: string;
  description?: string;
  inherited?: boolean;
  /** Slots: the prop takes JSX (`node`), or is a render function returning JSX (`render`). */
  slot?: "node" | "render";
}

export interface CatalogComponent {
  name: string;
  file: string;
  line: number;
  folder: string;
  shared: boolean;
  props: CatalogProp[];
  extends: string[];
  description?: string;
  uses: number;
}

export interface CatalogCallSite {
  tag: string;
  file: string;
  line: number;
  column: number;
  src: string;
  props: Array<{ name: string; value: string; literal: boolean }>;
  spreads: string[];
  text: string;
}

export interface CatalogDetail extends CatalogComponent {
  callSites: CatalogCallSite[];
  /** CSS custom properties its source uses (#338); absent from older servers. */
  tokens?: string[];
}

/** The isolated component view (#211): which component the canvas shows instead of the app. */
export interface ComponentView {
  name: string;
  file: string;
}

/** Path of the Vite plugin's dev-only harness page (see @inspa/vite-plugin `HARNESS_PATH`). */
export const HARNESS_PATH = "/__inspa/component";

/** The harness page for `view` on the app's dev server, or null when `appUrl` isn't a URL. */
export function harnessUrl(appUrl: string, view: ComponentView): string | null {
  try {
    const u = new URL(HARNESS_PATH, new URL(appUrl).origin);
    u.searchParams.set("name", view.name);
    u.searchParams.set("file", view.file);
    return u.toString();
  } catch {
    return null;
  }
}
