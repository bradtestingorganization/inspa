/**
 * The app's pages on the canvas, host side.
 *
 * A project with no saved layout (`fresh`) gets one desktop frame per route of the app, at most AUTO_LAYOUT_CAP, on a
 * grid shaped to the canvas's free area, saved to `.inspa/workspace.json` through `/api/workspace`. Nothing moves them
 * again: a page found later goes at the end of the grid. A route with parameters has its frame with no page in it; the
 * app's screens are then asked for their links in one hidden frame, and a real URL found for it fills that frame.
 * Pages left out, or taken off since, are offered as "Add N more" and in the Pages list (doc.pages.missing).
 *
 * A new project has no page yet (`GET /api/routes` says `emptyRouter`): the canvas stays empty (doc.pages.blank) until the
 * first page is made, and is empty again when that is undone.
 *
 * A first run that finds no pages (an app with no router, #1543) keeps the default layout's one `/` screen and says so:
 * doc.pages.noRoutes puts the no-routes card over it. Closing the card (dismissNoRoutes) saves the layout, so the
 * next open is no longer a first run and the card stays closed.
 */
import {
  HISTORY_MOVED_EVENT,
  sampleData,
  AUTO_LAYOUT_CAP,
  canvasFreeArea,
  drawnBoxes,
  examplesFromLinks,
  gridAt,
  gridColumns,
  missingPages,
  needsExample,
  nextPlace,
  PAGE_H,
  PAGE_W,
  pagesOf,
  routeFor,
  SHOW_FRAMES_EVENT,
  routePath,
  type DocStore,
  type EditorCommands,
  type PageLinks,
  type RouteRef,
} from "@inspa/editor";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { resolveAppUrl, type InspaApi } from "../api.js";
import { ignoreFrameWindow } from "../api/source-rev.js";
import { newId, type WorkspaceDoc } from "../canvasModel.js";
import { parsePageLinks, PROTOCOL_VERSION } from "../protocol.js";
import type { ListedRoute } from "../modes/screenPages.js";
import { nameFromComponent, screenName } from "../screenName.js";
import { docOf } from "./EditorHost.js";
import { SAMPLE_CHANGED } from "./dataCommands.js";
import { ROUTES_ADDED_EVENT } from "./hostRuns.js";
import { layoutTurn } from "./layoutTurn.js";

export const SCAN_PAGE_TIMEOUT_MS = 6000;
export const SCAN_SETTLE_MS = 300;
/** Loading page after page for their links would slow the pages' own pictures down: the scan waits this long per page. */
export const SCAN_WAIT_PER_PAGE_MS = 700;

type ListedPage = RouteRef & { page?: { component?: string } };
type Box = { x: number; y: number; w: number; h: number };

/** The first open's layout: every page on a grid with `cols` columns. */
export function pageGrid(ws: WorkspaceDoc, paths: readonly string[], cols: number): WorkspaceDoc {
  return {
    ...ws,
    screens: paths.map((route, i) => ({ id: `s${i + 1}`, route, viewport: "desktop", ...gridAt(i, cols), w: PAGE_W, h: PAGE_H })),
  };
}

/**
 * The layout with these pages on it: one that is an example of a route waiting for one fills its screen, the rest go
 * after the last page, clear of `taken` (what else is on the canvas). Paths already shown are skipped.
 */
export function withPages(ws: WorkspaceDoc, paths: readonly string[], routes: readonly RouteRef[], taken: readonly Box[] = []): WorkspaceDoc {
  let screens = ws.screens;
  for (const raw of paths) {
    const route = routePath(raw);
    // An address with a query is a screen of its own.
    const query = raw.includes("?");
    if (!route.startsWith("/") || screens.some((s) => (query ? s.route === raw : routePath(s.route) === route) && !s.branch)) continue;
    const pattern = routeFor(routes, route)?.path;
    // `/orders/1005` is "Order detail", as its component says, not "1005".
    const name = pattern && needsExample(pattern) && nameFromComponent((routes as readonly ListedPage[]).find((r) => r.path === pattern)?.page?.component);
    const label = name ? { label: name } : {};
    const waiting = screens.find((s) => needsExample(s.route) && routePath(s.route) === pattern);
    screens = waiting
      ? screens.map((s) => (s === waiting ? { ...label, ...s, route: raw } : s))
      : [
          ...screens,
          {
            id: newId(screens),
            route: query ? raw : route,
            ...label,
            viewport: "desktop",
            ...nextPlace(screens, [...screens, ...taken]),
            w: PAGE_W,
            h: PAGE_H,
          },
        ];
  }
  return screens === ws.screens ? ws : { ...ws, screens };
}

/** The layout without the pages at `gone`, nor those under them (`/orders/ORD-1`). Never empty, unless the app has no page (`blank`). */
export function withoutPages(ws: WorkspaceDoc, gone: readonly string[], blank = false): WorkspaceDoc {
  const at = (route: string) => gone.some((g) => routePath(route) === g || (g !== "/" && routePath(route).startsWith(`${g}/`)));
  const screens = ws.screens.filter((s) => s.branch || !at(s.route));
  return (screens.length || blank) && screens.length < ws.screens.length ? { ...ws, screens } : ws;
}

// History moved: an undone change takes the pages it added off the canvas, and a redone one brings them back.
export { HISTORY_MOVED_EVENT };

/** Asks each page for its links, one at a time, in one hidden frame, until `enough`. A page that does not answer is skipped. */
export function scanLinks(appUrl: string, paths: readonly string[], enough: (pages: PageLinks) => boolean): Promise<PageLinks> {
  return new Promise((done) => {
    const pages: PageLinks = {};
    let at = 0;
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:fixed;left:-9999px;top:0;width:1280px;height:800px;border:0;visibility:hidden";
    const run = () => {
      const path = paths[at];
      if (path === undefined || enough(pages)) {
        frame.remove();
        return done(pages);
      }
      let asks = 0;
      let last: string | null = null;
      let again: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        clearTimeout(giveUp);
        clearTimeout(again);
        window.removeEventListener("message", onMessage);
        at++;
        run();
      };
      const ask = () => {
        asks++;
        frame.contentWindow?.postMessage({ type: "inspa:get-links", version: PROTOCOL_VERSION }, "*");
      };
      const giveUp = setTimeout(stop, SCAN_PAGE_TIMEOUT_MS);
      const onMessage = (e: MessageEvent) => {
        const msg = e.data as { type?: unknown; version?: unknown; links?: unknown; nav?: unknown } | null;
        if (!msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION || e.source !== frame.contentWindow) return;
        if (msg.type === "inspa:ready") {
          if (!asks) ask();
        } else if (msg.type === "inspa:links") {
          const found = { links: parsePageLinks(msg.links), nav: parsePageLinks(msg.nav) };
          pages[path] = found;
          const key = JSON.stringify(found);
          if (key === last || asks >= 4) stop();
          else {
            last = key;
            again = setTimeout(ask, SCAN_SETTLE_MS);
          }
        }
      };
      window.addEventListener("message", onMessage);
      try {
        frame.src = new URL(path, appUrl).toString();
      } catch {
        stop();
      }
    };
    document.body.appendChild(frame);
    // Its pages are not the canvas: their overlays' `inspa:ready` and `inspa:selection-lost` must never drop the
    // tokens of what the designer selected on the canvas (#1615). Kept for good (held weakly, it goes with the frame):
    // a message a page posted just before the frame is removed arrives after it.
    ignoreFrameWindow(frame.contentWindow);
    run();
  });
}

/** What a `save` also does: say whether this is a first open with no routes (#1543), save even an unchanged layout. */
interface SaveOptions {
  noRoutes?: boolean;
  /** Write the layout read even when `change` keeps it, so the project is no longer on its first run. */
  keep?: boolean;
}

export function usePagesHost(
  api: InspaApi,
  doc: DocStore,
  query: string,
): Pick<EditorCommands, "addPages" | "dismissNoRoutes" | "firstPages" | "addFirstPage"> {
  /** At the last look, the app was a new project with no page yet. */
  const blank = useRef(false);
  /** Pages deleted since the editor opened that something still links to: not offered as pages to add. */
  const dead = useRef(new Set<string>());
  /** The app's pages at the last look. */
  const known = useRef<ListedRoute[] | null>(null);
  const offCanvas = useCallback((have: readonly { route: string }[], routes: readonly ListedPage[]) => {
    const missing = missingPages(have, routes).filter((r) => !dead.current.has(r));
    const component = (route: string) => routes.find((r) => r.path === route)?.page?.component;
    return { missing, names: Object.fromEntries(missing.map((route) => [route, screenName({ route }, component(route))])) };
  }, []);
  // A page taken off the canvas, or put back, on its own.
  useEffect(
    () =>
      doc.subscribe((s, was) => {
        if (s.frames === was.frames || s.pages !== was.pages || !s.loaded || !known.current) return;
        s.mirror({ pages: { ...s.pages, ...offCanvas(s.frames, known.current) } });
      }),
    [doc, offCanvas],
  );
  const save = useMemo(() => {
    let queue: Promise<unknown> = Promise.resolve();
    // Each write reads the layout fresh and saves; the doc store follows the saved layout.
    return (change: (ws: WorkspaceDoc) => WorkspaceDoc, routes: Array<RouteRef & { layouts?: string[] }>, opts: SaveOptions = {}) => {
      queue = queue
        .catch(() => undefined)
        .then(async () => {
          // Nothing to save (any open but the first): only the pages facts. The layout read here may already be stale,
          // a move or an arrange saving meanwhile, and mirroring its frames would put them back where they were.
          const { saved, changed } = await layoutTurn(api, async () => {
            const { workspace } = await api.getWorkspace!();
            const next = change(workspace);
            const changed = next !== workspace;
            return { changed, saved: changed || opts.keep ? await api.saveWorkspace!(next) : workspace };
          });
          // Read last: a design can open while the pages are looked at, and its pages have an address of their own.
          const appUrl = await resolveAppUrl(api, query);
          const noRoutes = opts.noRoutes ?? doc.getState().pages.noRoutes;
          doc.getState().mirror({
            ...(changed || !doc.getState().loaded ? docOf(saved, appUrl) : {}),
            loaded: true,
            pages: {
              ...offCanvas(saved.screens, routes),
              // SR-4: the routes' shared layout files, the editor's shell until two frames report their page's sources.
              layouts: [...new Set(routes.flatMap((r) => r.layouts ?? []))],
              ...(noRoutes ? { noRoutes: true } : {}),
              ...(blank.current ? { blank: true } : {}),
            },
          });
        });
      return queue;
    };
  }, [api, doc, query, offCanvas]);

  /** A page whose address needs an example (`/invoices/:id`) gets one that another of the app's pages links to. */
  const fillExamples = useCallback(
    async (shown: readonly string[], routes: RouteRef[], appUrl: string, live: () => boolean) => {
      const waiting = shown.filter(needsExample).length;
      if (!waiting) return;
      await new Promise((r) => setTimeout(r, SCAN_WAIT_PER_PAGE_MS * shown.length));
      if (!live()) return;
      const found = (links: PageLinks) => examplesFromLinks(doc.getState().frames, routes, links);
      const links = await scanLinks(
        appUrl,
        shown.filter((p) => !needsExample(p)),
        (l) => found(l).length >= waiting,
      );
      // What no page links to: something of its kind that is in the app's stand-in database.
      const kept = found(links).length < waiting ? ((await api.getRoutes?.().catch(() => null))?.routes ?? []).flatMap((r) => r.example ?? []) : [];
      const examples = found({ ...links, "": { links: kept, nav: [] } });
      if (live() && examples.length) await save((ws) => withPages(ws, examples, routes), routes);
    },
    [api, doc, save],
  );

  // Pages just filled with sample data have links, so a page that needed an example (`/customers/:id`) can have one.
  useEffect(() => {
    let live = true;
    const fill = async () => {
      const shown = doc
        .getState()
        .frames.filter((f) => f.route && !f.draft)
        .map((f) => f.route);
      const appUrl = sampleData().on && known.current ? await resolveAppUrl(api, query) : null;
      if (appUrl) await fillExamples(shown, known.current!, appUrl, () => live);
    };
    const on = () => void fill().catch(() => undefined);
    window.addEventListener(SAMPLE_CHANGED, on);
    return () => {
      live = false;
      window.removeEventListener(SAMPLE_CHANGED, on);
    };
  }, [api, doc, query, fillExamples]);

  // Screens › Shared sections (#1413, C07): an HTML/CSS project's partials, fetched with the pages. Any other project
  // gets none, so the group doesn't show.
  useEffect(() => {
    if (!api.getSections) return;
    let live = true;
    api
      .getSections()
      .then((list) => live && doc.getState().mirror({ sections: list.map(({ name, file, pages, label }) => ({ name, file, pages, label })) }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api, doc]);

  useEffect(() => {
    if (!api.getWorkspace || !api.saveWorkspace || !api.getRoutes) return;
    let live = true;
    void (async () => {
      const [{ fresh: first, workspace }, list, appUrl] = await Promise.all([
        api.getWorkspace!(),
        api.getRoutes!().catch(() => null),
        resolveAppUrl(api, query),
      ]);
      if (!live) return;
      const routes = list?.routes ?? [];
      if (list) known.current = routes;
      blank.current = list?.empty === true;
      // A canvas whose last page was removed opens with the app's pages again: with none there is nothing to work on.
      const emptied = !first && !workspace.screens.length && !blank.current;
      const fresh = first || emptied;
      const listed = fresh ? pagesOf(routes) : [];
      const pages = emptied && !listed.length ? ["/"] : listed;
      // An app whose routes all take parameters keeps the default layout's `/`: it may have a page there all the same.
      const shown = (pages.every(needsExample) && pages.length ? ["/", ...pages] : pages).slice(0, AUTO_LAYOUT_CAP);
      // #1543: a first run of an app with no routes keeps the default layout's `/` screen, with the no-routes card over
      // it.
      const noRoutes = first === true && list?.routes.length === 0 && !blank.current;
      try {
        // A new project has no page, so its canvas starts empty.
        const change = (ws: WorkspaceDoc) =>
          blank.current
            ? withoutPages(
                ws,
                ws.screens.map((s) => routePath(s.route)),
                true,
              )
            : shown.length
              ? pageGrid(ws, shown, gridColumns(shown.length, canvasFreeArea() ?? { w: 16, h: 10 }))
              : ws;
        await save(change, routes, { noRoutes });
      } catch {
        // The layout could not be saved: the canvas still opens, on the one it read.
        if (live && !doc.getState().loaded) doc.getState().mirror({ ...docOf(workspace, appUrl), loaded: true });
        return;
      }
      if (appUrl && live) await fillExamples(shown, routes, appUrl, () => live);
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api, doc, query, save, fillExamples]);

  // SR-6 (#1386): a run that added pages (an open or project-level prompt) gets a screen per new page, after the others.
  // The canvas goes to them: they are what was asked for.
  useEffect(() => {
    if (!api.getWorkspace || !api.saveWorkspace || !api.getRoutes) return;
    let live = true;
    /** Where pages stood when History last moved: one that comes back goes there. */
    const stood = new Map<string, Box>();
    const add = async (routes: readonly string[], list: ListedRoute[], url: string | null) => {
      // A page the app switches to by hand isn't listed, and still needs its example.
      const all = [...list, ...routes.filter((r) => needsExample(r) && !list.some((l) => l.path === r)).map((path) => ({ path }))];
      const had = new Set(doc.getState().frames.map((f) => f.id));
      await save((ws) => {
        const frames = doc.getState().frames;
        const next = withPages(ws, routes, all, frames.length ? frames : drawnBoxes());
        return next === ws ? ws : { ...next, screens: next.screens.map((s) => (ws.screens.includes(s) ? s : { ...s, ...stood.get(s.route) })) };
      }, all);
      const ids = doc
        .getState()
        .frames.filter((f) => !had.has(f.id))
        .map((f) => f.id);
      if (ids.length) window.dispatchEvent(new CustomEvent(SHOW_FRAMES_EVENT, { detail: { ids } }));
      const others = doc.getState().frames.flatMap((f) => (f.route && !routes.includes(f.route) ? [f.route] : []));
      if (url && routes.some(needsExample)) await fillExamples([...routes, ...others], all, url, () => live);
    };
    const look = async (then: (list: ListedRoute[], was: ListedRoute[] | null, url: string | null) => Promise<void>) => {
      const [{ routes, empty }, url] = await Promise.all([api.getRoutes!(), resolveAppUrl(api, query)]);
      const was = known.current;
      blank.current = empty === true;
      known.current = routes;
      await then(routes, was, url);
    };
    const onAdded = (e: Event) => {
      const added = (e as CustomEvent<{ routes?: unknown }>).detail?.routes;
      const routes = Array.isArray(added) ? added.filter((r): r is string => typeof r === "string" && r.startsWith("/")) : [];
      if (routes.length) void look((list, _was, url) => add(routes, list, url)).catch(() => undefined);
    };
    const onMoved = () => {
      for (const { route, x, y, w, h } of doc.getState().frames) if (route) stood.set(route, { x, y, w, h });
      void look(async (list, was, url) => {
        if (!was) return;
        // A deleted page that something still links to is listed as that link only: it is no page any more.
        const missing = (r: ListedRoute, from: ListedRoute[]) => {
          const same = from.find((l) => l.path === r.path);
          return !same || (same.source === "link" && r.source !== "link");
        };
        const gone = was.filter((r) => missing(r, list)).map((r) => r.path);
        for (const r of gone) dead.current.add(r);
        if (gone.length) await save((ws) => withoutPages(ws, gone, blank.current), list);
        const back = list.filter((r) => missing(r, was)).flatMap((r) => [r.path, ...[...stood.keys()].filter((s) => s.startsWith(`${r.path}/`))]);
        for (const r of back) dead.current.delete(r);
        if (back.length) await add(back, list, url);
      }).catch(() => undefined);
    };
    window.addEventListener(ROUTES_ADDED_EVENT, onAdded);
    window.addEventListener(HISTORY_MOVED_EVENT, onMoved);
    return () => {
      live = false;
      window.removeEventListener(ROUTES_ADDED_EVENT, onAdded);
      window.removeEventListener(HISTORY_MOVED_EVENT, onMoved);
    };
  }, [api, doc, query, save, fillExamples]);

  return useMemo(
    () =>
      api.getRoutes && api.getWorkspace && api.saveWorkspace
        ? {
            ...(api.getFirstPages && api.addFirstPage
              ? {
                  firstPages: () => api.getFirstPages!(),
                  // The canvas shows it the way it shows a page an agent made.
                  addFirstPage: async (id: string) => {
                    await api.addFirstPage!(id);
                    window.dispatchEvent(new CustomEvent(ROUTES_ADDED_EVENT, { detail: { routes: ["/"] } }));
                  },
                }
              : {}),
            addPages: (paths: readonly string[]) => {
              const had = new Set(doc.getState().frames.map((f) => f.id));
              void api.getRoutes!().then(async (list) => {
                // Undo compares with this, to take the page off again.
                known.current = list.routes;
                await save((ws) => withPages(ws, paths, list.routes, doc.getState().frames), list.routes);
                // One picked from the list: the canvas goes to it.
                const added = doc.getState().frames.find((f) => paths.length === 1 && !had.has(f.id));
                if (added) window.dispatchEvent(new CustomEvent(SHOW_FRAMES_EVENT, { detail: { ids: [added.id] } }));
              });
            },
            // #1543: the card goes at once; the layout is saved as it is, so the next open is not a first run.
            dismissNoRoutes: () => {
              const { pages } = doc.getState();
              if (pages.noRoutes) doc.getState().mirror({ pages: { ...pages, noRoutes: false } });
              void api.getRoutes!()
                .then((list) => save((ws) => ws, list.routes, { noRoutes: false, keep: true }))
                .catch(() => undefined);
            },
          }
        : {},
    [api, doc, query, save],
  );
}
