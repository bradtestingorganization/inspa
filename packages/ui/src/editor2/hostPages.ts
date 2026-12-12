/**
 * First run and "Add N more", host side (master doc > E03 Canvas SH-6; classic canvasAutoLayout.ts, CanvasFirstRun.tsx).
 *
 * A project with no saved layout (`fresh`) gets one desktop frame per page of the app (its routes without parameters,
 * at most AUTO_LAYOUT_CAP), laid out on a grid, saved to `.inspa/workspace.json` through `/api/workspace`. Then every
 * screen is asked for its links in one hidden frame: a real URL found for a route with parameters becomes a frame, and
 * links between screens become flows (arrows). Pages left out are offered as "Add N more" (doc.pages.missing).
 *
 * A first run that finds no pages (an app with no router, #1543) keeps the default layout's one `/` screen and says so:
 * doc.pages.noRoutes puts the no-routes card over it. Closing the card (dismissNoRoutes) saves the layout, so the
 * next open is no longer a first run and the card stays closed.
 */
import {
  AUTO_LAYOUT_CAP,
  chainsFromLinks,
  examplesFromLinks,
  gridAt,
  missingPages,
  nameForRoute,
  pagesOf,
  routePath,
  routesNeedingExample,
  type DocStore,
  type EditorCommands,
  type PageLinks,
  type RouteRef,
} from "@inspa/editor";
import { arrangeByFlow } from "@inspa/editor/pure";
import { useEffect, useMemo } from "react";
import { resolveAppUrl, type InspaApi } from "../api.js";
import { ignoreFrameWindow } from "../api/source-rev.js";
import { newId, SCREEN_VIEWPORTS, type Screen, type WorkspaceDoc } from "../canvasModel.js";
import { parsePageLinks, PROTOCOL_VERSION } from "../protocol.js";
import { docOf } from "./EditorHost.js";
import { withAddedScreens } from "../modes/screenPages.js";
import { ROUTES_ADDED_EVENT } from "./hostRuns.js";

export const SCAN_PAGE_TIMEOUT_MS = 6000;
export const SCAN_SETTLE_MS = 300;

/** The layout with a desktop screen per path (skipping paths already shown), on a grid (`reset`: from the origin, else below what is there). */
export function withPages(ws: WorkspaceDoc, paths: readonly string[], reset = false): WorkspaceDoc {
  const { w, h } = SCREEN_VIEWPORTS[0]!;
  const have = new Set(ws.screens.map((s) => routePath(s.route)));
  let screens = [...ws.screens];
  const below = screens.length ? Math.max(...screens.map((s) => s.y + s.h)) + 120 : 0;
  let n = 0;
  for (const raw of paths) {
    const path = routePath(raw);
    if (!path.startsWith("/") || have.has(path)) continue;
    have.add(path);
    const at = gridAt(n++, { x: 0, y: reset ? 0 : below });
    screens = [...screens, { id: newId(screens), route: path, viewport: "desktop", ...at, w, h } as Screen];
  }
  return screens.length === ws.screens.length ? ws : { ...ws, screens };
}

/** The layout with flows added: one per chain of real links, named for the page it starts at. */
export function withChains(ws: WorkspaceDoc, chains: string[][]): WorkspaceDoc {
  if (!chains.length) return ws;
  const flows = [...(ws.flows ?? [])];
  for (const screens of chains) {
    const first = ws.screens.find((s) => s.id === screens[0]);
    const base = first ? nameForRoute(first.route) : "Flow";
    let name = base;
    for (let n = 2; flows.some((f) => f.name === name); n++) name = `${base} ${n}`;
    let n = flows.length + 1;
    while (flows.some((f) => f.id === `flow${n}`)) n++;
    flows.push({ id: `flow${n}`, name, screens });
  }
  return { ...ws, flows };
}

/** First open (FR-15): the screens left to right in navigation order, one column per depth, so the arrows read left to right. */
export function arrangedByChains(ws: WorkspaceDoc, chains: string[][]): WorkspaceDoc {
  if (!chains.length) return ws;
  const links = chains.flatMap((c) => c.slice(1).map((to, i) => ({ from: c[i]!, to })));
  const place = arrangeByFlow(
    ws.screens.map((s) => ({ id: s.id, route: s.route, x: s.x, y: s.y, w: s.w, h: s.h })),
    links,
    { everything: true },
  );
  return { ...ws, screens: ws.screens.map((s) => ({ ...s, ...(place.get(s.id) ?? {}) })) };
}

/** Asks each page for its links, one at a time, in one hidden frame. A page that does not answer is skipped. */
export function scanLinks(appUrl: string, paths: string[], follow: (pages: PageLinks) => string[], max = 48): Promise<PageLinks> {
  return new Promise((done) => {
    const pages: PageLinks = {};
    const queue = [...new Set(paths)].slice(0, max);
    let at = 0;
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:fixed;left:-9999px;top:0;width:1280px;height:800px;border:0;visibility:hidden";
    const run = () => {
      const path = queue[at];
      if (path === undefined) {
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
        for (const p of follow(pages)) if (!queue.includes(p) && queue.length < max) queue.push(p);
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

export function usePagesHost(api: InspaApi, doc: DocStore, query: string): Pick<EditorCommands, "addPages" | "dismissNoRoutes"> {
  const save = useMemo(() => {
    let queue: Promise<unknown> = Promise.resolve();
    // Each write reads the layout fresh and saves; the doc store follows the saved layout.
    return (
      change: (ws: WorkspaceDoc) => WorkspaceDoc,
      appUrl: string | null,
      routes: Array<RouteRef & { layouts?: string[] }>,
      refit = false,
      opts: SaveOptions = {},
    ) => {
      queue = queue.then(async () => {
        const { workspace } = await api.getWorkspace!();
        const next = change(workspace);
        // Nothing to save (any open but the first): only the pages facts. The layout read here may already be stale,
        // a move or an arrange saving meanwhile, and mirroring its frames would put them back where they were.
        const changed = next !== workspace;
        const saved = changed || opts.keep ? await api.saveWorkspace!(next) : workspace;
        const noRoutes = opts.noRoutes ?? doc.getState().pages.noRoutes;
        doc.getState().mirror({
          ...(changed ? docOf(saved, appUrl) : {}),
          pages: {
            missing: missingPages(saved.screens, routes),
            needExample: routesNeedingExample(saved.screens, routes),
            fit: (doc.getState().pages.fit ?? 0) + (refit ? 1 : 0),
            // SR-4: the routes' shared layout files, the editor's shell until two frames report their page's sources.
            layouts: [...new Set(routes.flatMap((r) => r.layouts ?? []))],
            ...(noRoutes ? { noRoutes: true } : {}),
          },
        });
      });
      return queue;
    };
  }, [api, doc]);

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
      const [{ fresh }, list, appUrl] = await Promise.all([api.getWorkspace!(), api.getRoutes!(), resolveAppUrl(api, query)]);
      if (!live) return;
      const routes = list.routes;
      const pages = pagesOf(routes);
      const first = fresh === true && pages.length > 0;
      // #1543: a first run of an app with no routes keeps the default layout's `/` screen, with the no-routes card over
      // it. (Routes that all take parameters are routes: those ask for an example URL instead.)
      const noRoutes = fresh === true && routes.length === 0;
      const cap = pages.slice(0, AUTO_LAYOUT_CAP);
      // The default layout's lone screen gives way to the app's pages.
      await save((ws) => (first ? withPages({ ...ws, screens: [] }, cap, true) : ws), appUrl, routes, first, { noRoutes });
      if (!first || !appUrl || !live) return;
      // The scan's screens are discovery: they land seconds after the person first sees the canvas, so they never
      // move the camera (#1230, CS-1). Only the first save above, the layout the first open shows, asks for the fit.
      const scanned = await scanLinks(appUrl, cap, (p) => examplesFromLinks(doc.getState().frames, routes, p).map((e) => e.path));
      if (!live) return;
      await save(
        (ws) => {
          const withEx = withPages(
            ws,
            examplesFromLinks(ws.screens, routes, scanned).map((e) => e.path),
          );
          const joined = new Set((withEx.flows ?? []).flatMap((f) => f.screens.slice(1).map((s, i) => `${f.screens[i]}>${s}`)));
          const chains = chainsFromLinks(withEx.screens, scanned, joined);
          return arrangedByChains(withChains(withEx, chains), chains);
        },
        appUrl,
        routes,
      );
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api, doc, query, save]);

  // SR-6 (#1386): a run that added pages (an open or project-level prompt) gets a screen per new page, below the others.
  // No refit (CS-1, #1230): a screen found mid-session never moves the camera.
  useEffect(() => {
    if (!api.getWorkspace || !api.saveWorkspace || !api.getRoutes) return;
    const on = (e: Event) => {
      const added = (e as CustomEvent<{ routes?: unknown }>).detail?.routes;
      const routes = Array.isArray(added) ? added.filter((r): r is string => typeof r === "string" && r.startsWith("/")) : [];
      if (!routes.length) return;
      void Promise.all([api.getRoutes!(), resolveAppUrl(api, query)])
        .then(([list, url]) => save((ws) => withAddedScreens(ws, routes), url, list.routes))
        .catch(() => undefined);
    };
    window.addEventListener(ROUTES_ADDED_EVENT, on);
    return () => window.removeEventListener(ROUTES_ADDED_EVENT, on);
  }, [api, query, save]);

  return useMemo(
    () =>
      api.getRoutes && api.getWorkspace && api.saveWorkspace
        ? {
            addPages: (paths: readonly string[]) => {
              void Promise.all([api.getRoutes!(), resolveAppUrl(api, query)]).then(([list, url]) => save((ws) => withPages(ws, paths), url, list.routes));
            },
            // #1543: the card goes at once; the layout is saved as it is, so the next open is not a first run.
            dismissNoRoutes: () => {
              const { pages } = doc.getState();
              if (pages.noRoutes) doc.getState().mirror({ pages: { ...pages, noRoutes: false } });
              void Promise.all([api.getRoutes!(), resolveAppUrl(api, query)])
                .then(([list, url]) => save((ws) => ws, url, list.routes, false, { noRoutes: false, keep: true }))
                .catch(() => undefined);
            },
          }
        : {},
    [api, doc, query, save],
  );
}
