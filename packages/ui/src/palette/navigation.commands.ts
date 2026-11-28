/** Navigation commands: open a catalog component, go to a route, back / forward. */
import { type Command, routeCommands } from "../commands.js";
import type { CatalogComponent } from "../components.js";
import type { PageItem } from "../pages.js";

export interface ComponentCommandsCtx {
  hasApp: boolean;
  catalog: readonly CatalogComponent[] | null;
  openComponent: (c: CatalogComponent) => void;
}

export function componentCommands(ctx: ComponentCommandsCtx): Command[] {
  return (ctx.catalog ?? []).map((c) => ({
    id: `component-${c.file}#${c.name}`,
    title: `Open component ${c.name}`,
    group: "Components",
    keywords: `${c.file} catalog`,
    section: "find" as const,
    kind: "component" as const,
    detail: c.file,
    disabled: !ctx.hasApp,
    run: () => ctx.openComponent(c),
  }));
}

export interface RouteCommandsCtx {
  pageItems: Array<Pick<PageItem, "route" | "label" | "dynamic" | "origin">>;
  /** The route on the canvas, or null (a component is open). */
  currentRoute: string | null;
  routesEnabled: boolean;
  canBack: boolean;
  canForward: boolean;
  openRoute: (route: string) => void;
  showPages: () => void;
  back: () => void;
  forward: () => void;
}

export function navRouteCommands(ctx: RouteCommandsCtx): Command[] {
  return routeCommands({
    items: ctx.pageItems,
    current: ctx.currentRoute,
    enabled: ctx.routesEnabled,
    canBack: ctx.canBack,
    canForward: ctx.canForward,
    open: ctx.openRoute,
    showPages: ctx.showPages,
    back: ctx.back,
    forward: ctx.forward,
  });
}
