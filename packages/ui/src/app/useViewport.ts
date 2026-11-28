import { useRef, useState } from "react";
import type { AppCommandContext } from "../palette/index.js";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import { type Breakpoint, BREAKPOINTS_KEY, GRID_KEY, parseBreakpoints, serializeBreakpoints, stepZoom, type ViewportId, VIEWPORTS } from "../viewport.js";
import type { FrameReadyHandler, ShortcutHandlers } from "./dispatch.js";

/**
 * How the canvas shows the app: the device preset and zoom, the layout grid (#280), and the
 * widths of the Breakpoints frames (#263).
 */
export function useViewport({
  initialViewport,
  appUrl,
  bpOn,
  broadcast,
  sendTo,
}: {
  /** Canvas home view (#327): the device preset the editor opens at. */
  initialViewport: ViewportId | undefined;
  appUrl: string | null | undefined;
  /** Breakpoints mode is on: presets and zoom apply to the single canvas only. */
  bpOn: boolean;
  broadcast: (msg: UiToOverlayMessage) => void;
  sendTo: (win: Window | null | undefined, msg: UiToOverlayMessage) => void;
}) {
  const [viewport, setViewport] = useState<ViewportId>(initialViewport ?? "fit");
  const [zoom, setZoom] = useState(100);
  // Layout grid / baseline overlay (#280): remembered for the browser session.
  const [grid, setGrid] = useState<boolean>(() => {
    try {
      return window.sessionStorage.getItem(GRID_KEY) === "1";
    } catch {
      return false;
    }
  });
  const gridRef = useRef(grid);
  gridRef.current = grid;
  const [breakpoints, setBreakpoints] = useState<Breakpoint[]>(() => {
    try {
      return parseBreakpoints(window.localStorage.getItem(BREAKPOINTS_KEY));
    } catch {
      return parseBreakpoints(null);
    }
  });
  const setBreakpointWidth = (i: number, width: number) => {
    setBreakpoints((cur) => {
      const next = cur.map((b, j) => (j === i ? { ...b, width } : b));
      try {
        window.localStorage.setItem(BREAKPOINTS_KEY, serializeBreakpoints(next));
      } catch {
        /* not remembered, still applied */
      }
      return next;
    });
  };
  const chooseGrid = (on: boolean) => {
    setGrid(on);
    try {
      window.sessionStorage.setItem(GRID_KEY, on ? "1" : "0");
    } catch {
      // Storage blocked: the toggle still works for this page.
    }
    broadcast({ type: "inspa:grid", version: PROTOCOL_VERSION, on });
  };
  const singleCanvas = !!appUrl && !bpOn;
  const presets = VIEWPORTS.filter((v) => v.width);
  const viewportShortcut = (n: 1 | 2 | 3): boolean => {
    const v = presets[n - 1];
    if (!v || !singleCanvas) return false;
    setViewport(v.id);
    return true;
  };
  const shortcuts = {
    "zoom-reset": () => {
      if (singleCanvas) setZoom(100);
      return true;
    },
    "zoom-in": () => {
      if (singleCanvas) setZoom((z) => stepZoom(z, 1));
      return true;
    },
    "zoom-out": () => {
      if (singleCanvas) setZoom((z) => stepZoom(z, -1));
      return true;
    },
    "viewport-1": () => viewportShortcut(1),
    "viewport-2": () => viewportShortcut(2),
    "viewport-3": () => viewportShortcut(3),
  } satisfies ShortcutHandlers;
  const onFrameReady: FrameReadyHandler = ({ source }) => {
    if (gridRef.current) sendTo(source, { type: "inspa:grid", version: PROTOCOL_VERSION, on: true });
  };
  const commands = {
    viewports: presets,
    singleCanvas,
    setViewport,
    zoomStep: (dir) => setZoom((z) => stepZoom(z, dir)),
    zoomReset: () => setZoom(100),
  } satisfies Partial<AppCommandContext>;
  return { viewport, setViewport, zoom, setZoom, grid, chooseGrid, breakpoints, setBreakpointWidth, singleCanvas, shortcuts, onFrameReady, commands };
}
