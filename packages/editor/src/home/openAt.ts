/** Home › Open a page: the canvas starts on that page, which is put on it when it is not there yet. */
import { useEffect, useRef } from "react";
import type { DocStore, Frame } from "../doc.js";
import type { ViewStore } from "../view.js";

export interface OpenAt {
  /** A path of the app, with its query; or a route's pattern (`/invoices/:id`). */
  page: string;
  /** Only this page, filling the canvas. */
  alone: boolean;
}

/** The screen that shows `page`: the same address, or for a pattern the example the canvas has of it. */
export function frameAt(frames: readonly Frame[], page: string): Frame | undefined {
  const exact = frames.find((f) => f.route === page);
  if (exact || !/[:*$[]/.test(page)) return exact;
  const parts = page.split("/");
  return frames.find((f) => {
    const at = f.route.split(/[?#]/)[0]!.split("/");
    return at.length === parts.length && parts.every((part, i) => /^[:*$[]/.test(part) || part === at[i]);
  });
}

export function useOpenAt(doc: DocStore, view: ViewStore, at: OpenAt | undefined, addPages: ((paths: readonly string[]) => void) | undefined) {
  const done = useRef(false);
  useEffect(() => {
    if (!at || done.current) return;
    let asked = false;
    const look = () => {
      const { loaded, frames } = doc.getState();
      if (!loaded || done.current) return;
      const frame = frameAt(frames, at.page);
      if (frame) {
        done.current = true;
        if (at.alone) view.getState().focusFrame(frame.id);
        else view.getState().select(frame.id);
      } else if (!asked) {
        asked = true;
        addPages?.([at.page]);
      }
    };
    look();
    return doc.subscribe(look);
  }, [doc, view, at, addPages]);
}
