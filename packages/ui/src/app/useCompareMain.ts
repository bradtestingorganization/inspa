import { useEffect, useRef, useState } from "react";
import type { InspaApi } from "../api.js";
import type { CompareMainView, CompareStatus } from "../CompareMain.js";
import type { ComponentView } from "../components.js";
import type { AppCommandContext } from "../palette/index.js";

/** Compare with main (#303): the app from the base branch next to (or over) the session canvas. */
export function useCompareMain({ api, bpOn, componentView }: { api: InspaApi; bpOn: boolean; componentView: ComponentView | null }) {
  const [compareMain, setCompareMain] = useState<CompareStatus>({ kind: "off" });
  const [compareView, setCompareView] = useState<CompareMainView>("side");
  const [compareOpacity, setCompareOpacity] = useState(50);
  const [compareDiff, setCompareDiff] = useState(false);
  /** Bumped on every toggle, so a slow start that was turned off meanwhile doesn't come back. */
  const compareSeq = useRef(0);
  // Compare with main (#303): one canvas at a time, so not with Breakpoints or a component view.
  const compareBlocked = !api.compareMain
    ? "Needs the Inspa CLI"
    : bpOn
      ? "Turn Breakpoints off to compare with main"
      : componentView
        ? "Back to the app to compare with main"
        : undefined;
  const compareOn = compareMain.kind !== "off";
  const toggleCompare = (on: boolean) => {
    if (!api.compareMain) return;
    const seq = ++compareSeq.current;
    if (!on) {
      setCompareMain({ kind: "off" });
      void api.compareMain(false).catch(() => undefined);
      return;
    }
    setCompareMain({ kind: "starting" });
    api.compareMain(true).then(
      (info) => {
        if (seq !== compareSeq.current) return;
        if (info.url) setCompareMain({ kind: "ready", url: info.url, ref: info.ref ?? "main", ...(info.commit ? { commit: info.commit } : {}) });
        else setCompareMain({ kind: "error", error: info.error ?? "The main app didn't start" });
      },
      (e: unknown) => {
        if (seq !== compareSeq.current) return;
        setCompareMain({ kind: "error", error: e instanceof Error ? e.message : String(e) });
      },
    );
  };
  // Breakpoints or a component view take the canvas: stop comparing.
  useEffect(() => {
    if (compareOn && (bpOn || componentView)) toggleCompare(false);
  }, [bpOn, componentView]);
  const commands = { compareOn, compareBlocked: !!compareBlocked, toggleCompare } satisfies Partial<AppCommandContext>;
  return { compareMain, compareView, setCompareView, compareOpacity, setCompareOpacity, compareDiff, setCompareDiff, compareBlocked, compareOn, toggleCompare, commands };
}
