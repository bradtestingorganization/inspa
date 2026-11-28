import { type MutableRefObject, useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { InspaApi, RouteList } from "../api.js";
import type { ComponentView } from "../components.js";
import { canBack, canForward, currentRoute, EMPTY_NAV, navReducer, pageItems, routeOf } from "../pages.js";
import type { AppCommandContext } from "../palette/index.js";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import { prototypeSlugOf } from "../PrototypeLink.js";
import type { LeftTab } from "../shell/LeftPanel.js";
import type { MessageHandlers } from "./dispatch.js";

/**
 * Pages (#264): the canvas's route with its back / forward stack, the app's routes and the ones
 * visited, and keeping every Breakpoints frame on the same page.
 */
export function usePages({
  api,
  initialRoute,
  appUrl,
  componentView,
  bpOnRef,
  frameWindows,
  sendTo,
  send,
  broadcast,
  appHref,
  keepDataState,
  showLeft,
}: {
  api: InspaApi;
  /** Canvas home view (#327): the page the editor opens on. */
  initialRoute: string | undefined;
  appUrl: string | null | undefined;
  componentView: ComponentView | null;
  /** Breakpoints mode (#263) is on, read when a message arrives. */
  bpOnRef: MutableRefObject<boolean>;
  frameWindows: () => Array<Window | null>;
  sendTo: (win: Window | null | undefined, msg: UiToOverlayMessage) => void;
  send: (msg: UiToOverlayMessage) => void;
  broadcast: (msg: UiToOverlayMessage) => void;
  /** `location.href` of the app on the canvas. */
  appHref: MutableRefObject<string | null>;
  /** Data states (#291): puts a dropped state parameter back; true when the frame was sent to the fixed route. */
  keepDataState: (win: Window | null | undefined, url: unknown) => boolean;
  showLeft: (t: LeftTab) => void;
}) {
  // Pages (#264): the canvas's route, a back/forward stack, the app's routes and the ones visited.
  const [nav, dispatchNav] = useReducer(navReducer, initialRoute, (r?: string) => (r ? { stack: [r], at: 0, pending: null } : EMPTY_NAV));
  const [routes, setRoutes] = useState<RouteList | null>(null);
  const [visited, setVisited] = useState<string[]>([]);
  const route = currentRoute(nav);
  const routeRef = useRef(route);
  routeRef.current = route;
  /** What a session step records as its page: the canvas route, when known. */
  const routeField = () => (routeRef.current ? { route: routeRef.current } : {});
  const seenUrl = useCallback((url: unknown) => {
    const r = typeof url === "string" ? routeOf(url) : null;
    // The isolated component view (#211) is Inspa's own page, not one of the app's.
    if (!r || r.startsWith("/__inspa")) return;
    dispatchNav({ type: "seen", route: r });
    setVisited((v) => (v.includes(r) ? v : [...v, r].slice(-50)));
  }, []);
  /** Pages (#264) in Breakpoints mode: the route each frame last reported (or was sent to). */
  const frameRoutes = useRef<Array<string | null>>([]);
  /** Frame `from` is on `url`: move every other frame there too, so all widths show one page. */
  const syncRoute = useCallback(
    (from: number, url: unknown) => {
      const r = typeof url === "string" ? routeOf(url) : null;
      if (!r || from < 0) return;
      frameRoutes.current[from] = r;
      if (!bpOnRef.current || r.startsWith("/__inspa")) return;
      frameWindows().forEach((w, i) => {
        if (i === from || !w || frameRoutes.current[i] === r) return;
        frameRoutes.current[i] = r;
        sendTo(w, { type: "inspa:route-go", version: PROTOCOL_VERSION, path: r });
      });
    },
    [frameWindows, sendTo],
  );
  // Pages (#264): the app's routes, read from its source once.
  useEffect(() => {
    if (!api.getRoutes) {
      setRoutes({ router: "none", routes: [] });
      return;
    }
    let live = true;
    api.getRoutes().then(
      (r) => live && setRoutes(r),
      () => live && setRoutes({ router: "none", routes: [] }),
    );
    return () => {
      live = false;
    };
  }, [api]);
  // Every breakpoint frame (#263) moves together: the Pages tab and back/forward drive them all.
  const goPath = (path: string) => {
    frameRoutes.current = [];
    broadcast({ type: "inspa:route-go", version: PROTOCOL_VERSION, path });
  };
  const openRoute = (path: string) => goPath(path);
  const goStep = (to: "back" | "forward") => {
    if (to === "back" ? !canBack(nav) : !canForward(nav)) return;
    dispatchNav({ type: "go", to });
    // One frame walks its own history; several frames have different histories, so they
    // all go to the route the UI's stack points at.
    const target = nav.stack[nav.at + (to === "back" ? -1 : 1)];
    if (bpOnRef.current && target) goPath(target);
    else send({ type: "inspa:route-go", version: PROTOCOL_VERSION, to });
  };
  const goBack = () => goStep("back");
  const goForward = () => goStep("forward");
  const protoSlug = prototypeSlugOf(route);
  const onMessage = {
    "inspa:route": (msg, { source, idx }) => {
      appHref.current = msg.url;
      if (keepDataState(source, msg.url)) return;
      seenUrl(msg.url);
      syncRoute(idx, msg.url);
    },
  } satisfies MessageHandlers;
  const commands = {
    pageItems: pageItems(routes?.routes ?? [], visited),
    currentRoute: componentView ? null : route,
    routesEnabled: !!appUrl && !componentView,
    canBack: canBack(nav),
    canForward: canForward(nav),
    openRoute,
    showPages: () => showLeft("pages"),
    back: goBack,
    forward: goForward,
  } satisfies Partial<AppCommandContext>;
  return { nav, routes, visited, route, routeRef, routeField, seenUrl, frameRoutes, syncRoute, openRoute, goBack, goForward, protoSlug, onMessage, commands };
}
