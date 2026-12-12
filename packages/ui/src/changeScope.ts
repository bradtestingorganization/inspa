/**
 * Where a change applies (Changes, grouped): the **design system**, one or more **screens**, or, for the rare change
 * that is neither, the **whole app**.
 *
 * - Design system: token changes, and changes to files the whole app shares: token, theme and global style files, the
 *   Tailwind config, and shared component definitions (`components/`, `ui/`, `design-system/` at the top of the
 *   source tree).
 * - Screens: the page the change was made on (its route, query and hash left out), plus any other screen whose page
 *   file the change edited (with the canvas's routes known, `src/pages/Pricing.tsx` is `/pricing`).
 * - A change can be in several: a prompt on /pricing that edited the Button definition and the page lists under both,
 *   each saying where else it is ("Also in the design system").
 * - Whole app: a change with no page that touched no shared file (e.g. `src/lib/format.ts` from an outside edit).
 */
import type { SessionStep } from "./api/session.js";
import { screenName, typedName } from "./screenName.js";

export type ChangeScope = { kind: "system" } | { kind: "screen"; route: string } | { kind: "app" };

/** Files that style or configure the whole app, not one page. */
const SYSTEM_STYLE =
  /(^|\/)(tokens?|theme|themes|globals?|variables|design-tokens)[^/]*\.(css|scss|sass|less|json|ts|js)$|(^|\/)(index|app|main|styles?|base|reset)\.(css|scss|sass|less)$|(^|\/)tailwind\.config\.[cm]?[jt]s$/i;
/** Shared component definitions: `components/`, `ui/`, `design-system/` at the top of the source tree (or a package). */
const SHARED_COMPONENT = /^(?:(?:src|app|lib|packages\/[^/]+(?:\/src)?)\/)?(?:lib\/)?(components|ui|design-system|ds)\//i;

const norm = (f: string) => f.replace(/\\/g, "/").replace(/^\.\//, "");

/** A file of the design system: tokens, theme and global styles, the Tailwind config, a shared component. */
export function isSystemFile(file: string): boolean {
  const f = norm(file);
  return SYSTEM_STYLE.test(f) || SHARED_COMPONENT.test(f);
}

export function pageOf(route: string): string {
  const path = route.split(/[?#]/)[0] || "/";
  return path.startsWith("/") ? path : `/${path}`;
}

const slug = (s: string) => s.toLowerCase().replace(/[-_\s]/g, "");

/**
 * The screens a page file belongs to, among `routes`: `src/pages/Pricing.tsx`, `PricingPage.tsx` and
 * `app/pricing/page.tsx` are `/pricing`; `Home.tsx` / `index.tsx` under `pages/` or `app/` is `/`.
 */
export function routesOfFile(file: string, routes: readonly string[]): string[] {
  const parts = norm(file).split("/");
  const base = (parts.pop() ?? "").replace(/\.[^.]+$/, "");
  const generic = /^(page|index|route|\+page|layout)$/i.test(base);
  const name = generic ? (parts.pop() ?? "") : base;
  const inPages = parts.some((p) => /^(pages|app|routes|screens|views)$/i.test(p)) || generic;
  const key = slug(name.replace(/(page|screen|view|route)$/i, "") || name);
  const out: string[] = [];
  for (const r of routes) {
    const page = pageOf(r);
    const last = page.split("/").filter(Boolean).pop();
    const hit = last ? slug(last) === key && key !== "" : inPages && (key === "home" || key === "index" || key === "app" || key === "");
    if (hit && !out.includes(page)) out.push(page);
  }
  return out;
}

/** Every place a change applies, the design system first, then its screens (its own page first). */
export function changeScopes(step: Pick<SessionStep, "kind" | "route" | "files">, routes: readonly string[] = []): ChangeScope[] {
  const files = (step.files ?? []).map(norm);
  const system = step.kind === "tokens" || files.some(isSystemFile);
  const pageFiles = files.filter((f) => !isSystemFile(f));
  const screens: string[] = [];
  // Its own page, unless every file it changed is a design-system file (then it applies everywhere, not there).
  if (step.route && (pageFiles.length > 0 || (files.length === 0 && step.kind !== "tokens"))) screens.push(pageOf(step.route));
  for (const f of pageFiles) for (const r of routesOfFile(f, routes)) if (!screens.includes(r)) screens.push(r);
  const out: ChangeScope[] = [];
  if (system) out.push({ kind: "system" });
  for (const route of screens) out.push({ kind: "screen", route });
  if (!out.length) out.push({ kind: "app" });
  return out;
}

export interface ChangeGroup<T> {
  key: string;
  /** "Design system", "Whole app", or the screen: "Pricing · /pricing" (its title on the canvas), else its path. */
  label: string;
  scope: ChangeScope;
  steps: T[];
  /** Per step listed in more than one group: where else it is, e.g. "Also on 2 screens". */
  also: Map<number, string>;
}

export interface GroupOptions {
  /** The canvas's screen routes: a change that edited another screen's page file lists under it too. */
  routes?: readonly string[];
  /** Screen titles by route (the canvas workspace's labels), for the group label. */
  titles?: ReadonlyMap<string, string>;
}

/** "Pricing · /pricing" when the canvas names the screen, else its path. */
export function screenLabel(route: string, titles?: ReadonlyMap<string, string>): string {
  const t = titles?.get(route)?.trim();
  return t && t !== route ? `${t} · ${route}` : route;
}

function alsoText(scopes: readonly ChangeScope[], here: ChangeScope): string | null {
  const others = scopes.filter((s) => s !== here);
  if (!others.length) return null;
  const screens = others.filter((s) => s.kind === "screen").length;
  const sys = others.some((s) => s.kind === "system");
  const parts: string[] = [];
  if (screens) parts.push(`on ${screens}${here.kind === "screen" ? " other" : ""} screen${screens === 1 ? "" : "s"}`);
  if (sys) parts.push("in the design system");
  return `Also ${parts.join(" and ")}`;
}

/**
 * The steps grouped by where they apply, in the order given within each group: the design system first, then each
 * screen in the order its first change appears, then the whole app. A step that applies in several places is in each
 * of those groups. The session's start (step 0) is left out: it belongs to no group.
 */
export function groupChanges<T extends Pick<SessionStep, "n" | "kind" | "route" | "files">>(steps: readonly T[], opts: GroupOptions = {}): ChangeGroup<T>[] {
  const system: ChangeGroup<T> = { key: "system", label: "Design system", scope: { kind: "system" }, steps: [], also: new Map() };
  const app: ChangeGroup<T> = { key: "app", label: "Whole app", scope: { kind: "app" }, steps: [], also: new Map() };
  const pages = new Map<string, ChangeGroup<T>>();
  const routes = [...(opts.routes ?? []), ...(opts.titles ? [...opts.titles.keys()] : [])];
  for (const s of steps) {
    if (s.n === 0) continue;
    const scopes = changeScopes(s, routes);
    for (const scope of scopes) {
      let g: ChangeGroup<T>;
      if (scope.kind === "system") g = system;
      else if (scope.kind === "app") g = app;
      else {
        const found = pages.get(scope.route);
        g = found ?? { key: `screen:${scope.route}`, label: screenLabel(scope.route, opts.titles), scope, steps: [], also: new Map() };
        if (!found) pages.set(scope.route, g);
      }
      g.steps.push(s);
      const note = alsoText(scopes, scope);
      if (note) g.also.set(s.n, note);
    }
  }
  return [...(system.steps.length ? [system] : []), ...pages.values(), ...(app.steps.length ? [app] : [])];
}

/** Screen titles by route, from the canvas workspace's screens (the first labelled screen of a route wins). */
export function screenTitles(screens: ReadonlyArray<{ route: string; label?: string; branch?: string }>): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of screens) {
    if (s.branch) continue;
    const r = pageOf(s.route);
    const typed = typedName(s.label, s.route);
    if (typed && !out.has(r)) out.set(r, typed);
    else if (!out.has(r)) out.set(r, screenName({ route: r }));
  }
  return out;
}
