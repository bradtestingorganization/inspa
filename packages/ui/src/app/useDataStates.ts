import { useCallback, useRef, useState } from "react";
import { routeOf } from "../pages.js";
import { type DataStates, dataStateOf, type InspaMessage, parseDataStates, PROTOCOL_VERSION, type UiToOverlayMessage, withDataState } from "../protocol.js";

/** Data states (#291): what the app declared (from `inspa:ready`) and the one shown, or null for Live. */
export function useDataStates({ sendTo }: { sendTo: (win: Window | null | undefined, msg: UiToOverlayMessage) => void }) {
  const [dataStates, setDataStates] = useState<DataStates | null>(null);
  const dataStatesRef = useRef<DataStates | null>(null);
  dataStatesRef.current = dataStates;
  const [dataState, setDataState] = useState<string | null>(null);
  const dataStateRef = useRef<string | null>(null);
  dataStateRef.current = dataState;
  const dataFixAt = useRef<{ route: string; at: number } | null>(null);
  /** `inspa:ready`: what the app declares, and the state its URL already shows. */
  const readDeclared = (msg: Extract<InspaMessage, { type: "inspa:ready" }>) => {
    const decl = parseDataStates(msg.dataStates);
    setDataStates((cur) => (JSON.stringify(cur) === JSON.stringify(decl) ? cur : decl));
    // Opened on a state's URL (e.g. `?state=empty` typed by hand): show it as chosen.
    const r = routeOf(msg.url);
    if (decl && r && !dataStateRef.current && !r.startsWith("/__inspa")) {
      const v = dataStateOf(r, decl);
      if (v) {
        dataStateRef.current = v;
        setDataState(v);
      }
    }
  };
  /**
   * Data states (#291): the app navigated (or reloaded) without the chosen state's parameter.
   * Put it back on the same route, replacing the history entry. True when a fix was sent
   * (the frame then reports the fixed route).
   */
  const keepDataState = useCallback(
    (win: Window | null | undefined, url: unknown): boolean => {
      const decl = dataStatesRef.current;
      const want = dataStateRef.current;
      const r = typeof url === "string" ? routeOf(url) : null;
      if (!decl || !want || !r || r.startsWith("/__inspa") || dataStateOf(r, decl) === want) return false;
      // An app that keeps dropping the parameter: don't fight it in a loop.
      const now = Date.now();
      const last = dataFixAt.current;
      if (last && last.route === r && now - last.at < 1000) return false;
      dataFixAt.current = { route: r, at: now };
      sendTo(win, { type: "inspa:route-go", version: PROTOCOL_VERSION, path: withDataState(r, decl.query, want), replace: true });
      return true;
    },
    [sendTo],
  );
  /** Show a declared data state on the canvas, or the live data with null (#291). */
  const chooseDataState = (v: string | null) => {
    if (!dataStates || (v !== null && !dataStates.values.includes(v))) return;
    dataStateRef.current = v;
    setDataState(v);
  };
  return { dataStates, dataState, dataStatesRef, readDeclared, keepDataState, chooseDataState };
}
