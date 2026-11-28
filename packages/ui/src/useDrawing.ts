/**
 * Draw on the page (#734): the Draw tool's state for App. The marks with undo/redo, the boxes of
 * the page's stamped elements (asked from the overlay after every mark, so hit-testing uses the
 * screen as it was drawn on), and `pack()`, which turns the drawing into what the prompt sends:
 * the marks with their elements, plus the annotated screenshot when one can be taken.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { annotateScreenshot } from "./DrawLayer.js";
import { addMark, drawnMarks, EMPTY_DRAWING, redoMark, undoMark, type DrawnMark, type DrawState, type DrawTool, type Mark } from "./drawModel.js";
import type { PromptImage } from "./images.js";
import { isInspaMessage, PROTOCOL_VERSION, type BoxesMessage } from "./protocol.js";

export interface DrawingPack {
  marks: DrawnMark[];
  image?: PromptImage;
  /** Why there is no screenshot, when there isn't one. */
  note?: string;
}

export interface UseDrawingOptions {
  /** The app frame's window and origin (the single canvas). */
  frameWindow: () => Window | null;
  appOrigin: string | null;
  /** How long to wait for the overlay's boxes (ms). */
  timeoutMs?: number;
}

/** Ask the overlay for its boxes; null when it doesn't answer in time. */
export function askBoxes(win: Window | null, origin: string | null, timeoutMs = 2000): Promise<BoxesMessage | null> {
  if (!win || !origin) return Promise.resolve(null);
  const requestId = `draw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise((resolve) => {
    const done = (v: BoxesMessage | null) => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(v);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source !== win || e.origin !== origin || !isInspaMessage(e.data)) return;
      if (e.data.type === "inspa:boxes" && e.data.requestId === requestId) done(e.data);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    window.addEventListener("message", onMessage);
    try {
      win.postMessage({ type: "inspa:get-boxes", version: PROTOCOL_VERSION, requestId }, origin);
    } catch {
      done(null);
    }
  });
}

export function useDrawing({ frameWindow, appOrigin, timeoutMs }: UseDrawingOptions) {
  const [on, setOn] = useState(false);
  const [tool, setTool] = useState<DrawTool>("box");
  const [state, setState] = useState<DrawState>(EMPTY_DRAWING);
  const [boxes, setBoxes] = useState<BoxesMessage | null>(null);
  const asked = useRef(0);

  const refreshBoxes = useCallback(() => {
    const n = ++asked.current;
    void askBoxes(frameWindow(), appOrigin, timeoutMs).then((b) => {
      if (n === asked.current && b) setBoxes(b);
    });
  }, [frameWindow, appOrigin, timeoutMs]);

  const add = useCallback(
    (m: Mark) => {
      setState((s) => addMark(s, m));
      refreshBoxes();
    },
    [refreshBoxes],
  );
  const reset = useCallback(() => {
    setState(EMPTY_DRAWING);
    setBoxes(null);
    asked.current++;
  }, []);

  const targets = useMemo(() => (boxes && state.marks.length ? drawnMarks(state.marks, boxes.boxes) : null), [boxes, state.marks]);

  /**
   * The drawing as the prompt sends it. `shoot` takes the whole-page screenshot (the export
   * endpoint); without it, or when it fails, the marks still go, with a note why there's no image.
   */
  const pack = useCallback(
    async (shoot?: (view: { width: number; height: number }) => Promise<Blob>): Promise<DrawingPack | null> => {
      if (!state.marks.length) return null;
      const view = boxes ?? (await askBoxes(frameWindow(), appOrigin, timeoutMs));
      const marks = drawnMarks(state.marks, view?.boxes ?? []);
      if (!shoot) return { marks, note: "No screenshot: this server can't take one" };
      try {
        const size = { width: view?.width || 1280, height: view?.height || 800 };
        const blob = await shoot(size);
        const image = await annotateScreenshot(blob, state.marks, { scrollX: view?.scrollX ?? 0, scrollY: view?.scrollY ?? 0, ...size });
        return { marks, image };
      } catch (err) {
        return { marks, note: `Sent the marks without a screenshot: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
    [state.marks, boxes, frameWindow, appOrigin, timeoutMs],
  );

  return {
    on,
    setOn,
    toggle: () => setOn((o) => !o),
    tool,
    setTool,
    marks: state.marks,
    canUndo: state.marks.length > 0,
    canRedo: state.undone.length > 0,
    add,
    undo: () => setState(undoMark),
    redo: () => setState(redoMark),
    clear: reset,
    reset,
    targets,
    pack,
  };
}
