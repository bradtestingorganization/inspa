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

/** `file#Name` when another component shares the name, else `Name`: what `GET /api/components/:id` takes. */
export function componentId(c: Pick<CatalogComponent, "name" | "file">, all: Array<Pick<CatalogComponent, "name">>): string {
  return all.filter((x) => x.name === c.name).length > 1 ? `${c.file}#${c.name}` : c.name;
}

/** Case-insensitive match on name, folder or prop names. */
export function filterComponents<T extends CatalogComponent>(list: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter(
    (c) => c.name.toLowerCase().includes(q) || c.folder.toLowerCase().includes(q) || c.props.some((p) => p.name.toLowerCase() === q),
  );
}

/** Group by folder, keeping the server's order (shared components first). */
export function groupByFolder<T extends CatalogComponent>(list: T[]): Array<{ folder: string; shared: boolean; components: T[] }> {
  const groups: Array<{ folder: string; shared: boolean; components: T[] }> = [];
  for (const c of list) {
    let g = groups.find((x) => x.folder === c.folder);
    if (!g) groups.push((g = { folder: c.folder, shared: c.shared, components: [] }));
    g.components.push(c);
  }
  return groups;
}

export const usesText = (n: number) => `${n} use${n === 1 ? "" : "s"}`;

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
