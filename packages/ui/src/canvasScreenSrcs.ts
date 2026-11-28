/**
 * The canvas's side of the blast radius (#233, ./blastRadius.ts): it keeps stores/screenSrcs.tsx up to date with what
 * each screen's page renders, the screens' names and thumbnails, the focused screen and how to focus another.
 *
 * A screen's overlay reports its page's srcs (`inspa:page-srcs`) to whoever sent it `inspa:note-markers`: on each
 * frame's `inspa:ready` the canvas sends an empty list (no markers drawn) to every screen but the focused one, whose
 * frame is the editor's and gets the editor's own notes. Its reports then reach this window like the editor's do, and
 * are kept by screen id, also after the frame unloads.
 */
import { type RefObject, useEffect, useRef } from "react";
import type { Screen } from "./canvasModel.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { type BlastScreen, useScreenSrcsApi } from "./stores/screenSrcs.js";

export function useCanvasScreenSrcs({
  screens,
  frames,
  hostedId,
  title,
  shot,
  focus,
}: {
  screens: readonly Screen[];
  /** Each screen's live frame, by screen id (the canvas's own map). */
  frames: RefObject<Map<string, HTMLIFrameElement>>;
  /** The screen focused in the editor. */
  hostedId: string | null;
  title: (s: Screen) => string;
  /** The screen's cached shot URL, as the canvas shows it (null: none). */
  shot: (s: Screen) => string | null;
  /** Focus that screen. */
  focus: (s: Screen) => void;
}): void {
  const store = useScreenSrcsApi();
  const hostedRef = useRef(hostedId);
  hostedRef.current = hostedId;
  const screensRef = useRef(screens);
  screensRef.current = screens;
  const focusRef = useRef(focus);
  focusRef.current = focus;

  useEffect(() => {
    if (!store) return;
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: unknown; version?: unknown; srcs?: unknown } | null;
      if (!msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION) return;
      const id = [...(frames.current ?? [])].find(([, f]) => f.contentWindow === e.source)?.[0];
      if (!id) return;
      if (msg.type === "inspa:ready" && id !== hostedRef.current) {
        (e.source as Window).postMessage({ type: "inspa:note-markers", version: PROTOCOL_VERSION, notes: [] }, "*");
      } else if (msg.type === "inspa:page-srcs" && Array.isArray(msg.srcs)) {
        store.getState().setSrcs(id, msg.srcs.filter((x): x is string => typeof x === "string"));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [store, frames]);

  const list: BlastScreen[] = screens.map((s) => ({ id: s.id, title: title(s), shot: shot(s) }));
  const sig = JSON.stringify(list);
  useEffect(() => {
    store?.getState().setScreens(JSON.parse(sig) as BlastScreen[]);
  }, [store, sig]);
  useEffect(() => {
    store?.getState().setCurrent(hostedId);
  }, [store, hostedId]);
  useEffect(() => {
    if (!store) return;
    const go = (id: string) => {
      const s = screensRef.current.find((x) => x.id === id);
      if (s) focusRef.current(s);
    };
    store.getState().setFocus(go);
    return () => {
      if (store.getState().focus === go) store.getState().setFocus(null);
    };
  }, [store]);
}
