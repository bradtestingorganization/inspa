/**
 * Each screen's design check on the canvas (Ink v8, change list B11): how many off-system values the page has, for
 * the frame header's "N off-system" / "On system" badge, as in the prototype. The pages are read one at a time, again
 * after a hot reload; values marked as intentional in the source are not counted, as in the editor's check.
 *
 * Perf: every screen already runs a live frame on the canvas (the preload), so a screen is read in its own live frame
 * (`inspa:get-audit` to that frame) once its overlay says it is ready. A hidden frame (./FrameProbe.tsx, as the flow
 * report does) loads the page a second time only for a screen with no live frame, or one that did not answer in time:
 * loading every page twice kept the CPU busy for many seconds after the canvas opened.
 */
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { screenRoute, type Screen, type WorkspaceDoc } from "./canvasModel.js";
import { designCheck } from "./designCheckModel.js";
import { checkFindings, type CheckFindings } from "./designEmptyModel.js";
import type { ReportChecks } from "./FlowReport.js";
import { FrameProbe, PROBE_SETTLE_MS, PROBE_TIMEOUT_MS, type ProbeResult } from "./FrameProbe.js";
import { isAuditElements } from "./pageAuditModel.js";
import { type AuditElement, type DataStates, PROTOCOL_VERSION } from "./protocol.js";
import type { Token } from "./tokens.js";

const urlFor = (appUrl: string, route: string): string => {
  try {
    return new URL(route, appUrl).toString();
  } catch {
    return appUrl;
  }
};

/**
 * A screen's live frame, to read it there: its window once its overlay is ready, "pending" while it is still loading
 * (wait for it, at most PROBE_TIMEOUT_MS), or null when it has none to read (a hidden frame reads it).
 */
export type LiveFrameOf = (id: string) => Window | "pending" | null;

/**
 * Off-system counts by screen id (null: the page could not be read), the same findings counted by kind (the canvas's
 * Design tab with nothing selected, #146), and the hidden frame reading the next one.
 */
export function useScreenChecks(
  doc: WorkspaceDoc,
  appUrl: string | null | undefined,
  checks: ReportChecks | undefined,
  dataStates: DataStates | null,
  reloadKey: number,
  liveFrame?: LiveFrameOf,
): { counts: Record<string, number | null>; findings: Record<string, CheckFindings | null>; probe: ReactNode } {
  const [findings, setFindings] = useState<Record<string, CheckFindings | null>>({});
  const counts = useMemo(() => {
    const out: Record<string, number | null> = {};
    for (const [id, f] of Object.entries(findings)) out[id] = f ? f.count : null;
    return out;
  }, [findings]);
  const [tokens, setTokens] = useState<Token[] | null | undefined>(undefined);
  /** Screens read in a hidden frame after all: their live frame did not answer in time. */
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!checks?.loadTokens) return;
    let live = true;
    checks.loadTokens().then(
      (t) => live && setTokens(t),
      () => live && setTokens(null),
    );
    return () => {
      live = false;
    };
  }, [checks]);
  // A hot reload: every page is read again.
  const epoch = `${reloadKey}|${appUrl ?? ""}`;
  const seen = useRef(epoch);
  useEffect(() => {
    if (seen.current === epoch) return;
    seen.current = epoch;
    setFindings({});
    setHidden(new Set());
  }, [epoch]);
  const screens = doc.screens.filter((s) => !s.branch);
  const next: Screen | undefined = tokens ? screens.find((s) => !(s.id in findings)) : undefined;
  const done = (id: string, f: CheckFindings | null) => setFindings((cur) => ({ ...cur, [id]: f }));
  const onProbed = (s: Screen, r: ProbeResult) => {
    if (!r.audit || !tokens) return done(s.id, null);
    const audit = r.audit;
    const view = designCheck(audit, tokens);
    if (!checks?.loadIntentional || !view.srcs.length) return done(s.id, checkFindings(view.open));
    checks.loadIntentional(view.srcs).then(
      (marks) => done(s.id, checkFindings(designCheck(audit, tokens, marks).open)),
      () => done(s.id, checkFindings(view.open)),
    );
  };
  const onProbedRef = useRef(onProbed);
  onProbedRef.current = onProbed;
  const nextRef = useRef(next);
  nextRef.current = next;

  const live = next && appUrl && liveFrame && !hidden.has(next.id) ? liveFrame(next.id) : null;
  const nextId = next?.id ?? null;
  const pending = live === "pending";
  const liveWin = live && live !== "pending" ? live : null;
  // Still loading: wait for it, then read it in a hidden frame if it never got ready.
  useEffect(() => {
    if (!nextId || !pending) return;
    const t = setTimeout(() => setHidden((cur) => new Set(cur).add(nextId)), PROBE_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [nextId, pending, epoch]);
  // Ready: ask its overlay for the audit, and take the last one once the page has been quiet for a moment.
  useEffect(() => {
    const screen = nextRef.current;
    if (!nextId || !liveWin || !screen) return;
    let audit: AuditElement[] | null = null;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const stop = () => {
      try {
        liveWin.postMessage({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false }, "*");
      } catch {
        // the frame went
      }
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      stop();
      onProbedRef.current(screen, { links: [], nav: [], audit, answered: true, dataStates: null });
    };
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: unknown; version?: unknown; elements?: unknown } | null;
      if (e.source !== liveWin || !msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION || msg.type !== "inspa:audit") return;
      if (!isAuditElements(msg.elements)) return;
      audit = msg.elements;
      if (settle !== undefined) clearTimeout(settle);
      settle = setTimeout(finish, PROBE_SETTLE_MS);
    };
    // No answer in time: a hidden frame reads it after all.
    const giveUp = setTimeout(() => {
      if (audit) return finish();
      finished = true;
      stop();
      setHidden((cur) => new Set(cur).add(nextId));
    }, PROBE_TIMEOUT_MS);
    window.addEventListener("message", onMessage);
    try {
      liveWin.postMessage({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true }, "*");
    } catch {
      // the frame went: the time-out hands it to a hidden frame
    }
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(giveUp);
      if (settle !== undefined) clearTimeout(settle);
      if (!finished) stop();
    };
  }, [nextId, liveWin, epoch]);

  const probe =
    next && appUrl && !live ? <FrameProbe key={`${next.id}|${epoch}`} url={urlFor(appUrl, screenRoute(next, dataStates))} audit onDone={(r) => onProbed(next, r)} /> : null;
  return { counts, findings, probe };
}
