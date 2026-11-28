/**
 * A hidden frame that asks one page of the running app what the canvas needs to know about it,
 * without showing it: its links (`inspa:get-links`, #1374) and its design check facts
 * (`inspa:get-audit`, #351). Used by the flow report (#1379) for each step and by a component
 * node (#1377) for its component's harness page. It reads only; nothing in the app changes.
 */
import { useEffect, useRef } from "react";
import { isAuditElements } from "./pageAuditModel.js";
import { type AuditElement, type DataStates, parseDataStates, parsePageLinks, PROTOCOL_VERSION } from "./protocol.js";

export interface ProbeResult {
  /** Paths the page's content links to, and paths only its navigation links to. */
  links: string[];
  nav: string[];
  /** The page's audit facts; null when it didn't answer. */
  audit: AuditElement[] | null;
  /** False when the page never answered (no overlay in it, or it failed to load). */
  answered: boolean;
  /** The data states the app declares (#291), as the page's overlay reported them. */
  dataStates: DataStates | null;
}

/** How long a page gets to answer, and how long after its last answer it counts as settled, in ms. */
export const PROBE_TIMEOUT_MS = 10_000;
export const PROBE_SETTLE_MS = 500;
/** Most times one page is asked for its links. */
const PROBE_MAX_ASKS = 4;

export interface FrameProbeProps {
  url: string;
  links?: boolean;
  audit?: boolean;
  onDone: (result: ProbeResult) => void;
  timeoutMs?: number;
}

export function FrameProbe({ url, links = false, audit = false, onDone, timeoutMs = PROBE_TIMEOUT_MS }: FrameProbeProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    const got: ProbeResult = { links: [], nav: [], audit: null, answered: false, dataStates: null };
    // Links are asked again until two answers agree (the page may still be rendering), as the first run's scan does.
    let haveLinks = !links;
    let lastLinks: string | null = null;
    let asks = 0;
    let again: ReturnType<typeof setTimeout> | undefined;
    let haveAudit = !audit;
    let finished = false;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (finished) return;
      finished = true;
      // Stop the overlay's audit watch before the frame goes.
      if (audit) frame.current?.contentWindow?.postMessage({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false }, "*");
      done.current(got);
    };
    const giveUp = setTimeout(finish, timeoutMs);
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: unknown; version?: unknown; links?: unknown; nav?: unknown; elements?: unknown; dataStates?: unknown } | null;
      if (!msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION || e.source !== frame.current?.contentWindow) return;
      const win = e.source as Window;
      if (msg.type === "inspa:ready") {
        got.answered = true;
        got.dataStates = parseDataStates(msg.dataStates);
        win.postMessage({ type: "inspa:hello", version: PROTOCOL_VERSION }, "*");
        if (links && !asks) askLinks(win);
        if (audit) win.postMessage({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true }, "*");
        return;
      } else if (msg.type === "inspa:links" && links) {
        got.links = parsePageLinks(msg.links);
        got.nav = parsePageLinks(msg.nav);
        const key = JSON.stringify([got.links, got.nav]);
        if (key === lastLinks || asks >= PROBE_MAX_ASKS) haveLinks = true;
        else {
          lastLinks = key;
          again = setTimeout(() => askLinks(win), PROBE_SETTLE_MS);
        }
      } else if (msg.type === "inspa:audit" && audit && isAuditElements(msg.elements)) {
        got.audit = msg.elements;
        haveAudit = true;
      } else return;
      if (!haveLinks || !haveAudit) return;
      // The audit is sent again after each change to the page: done once it has been quiet for a moment.
      if (settle !== undefined) clearTimeout(settle);
      settle = setTimeout(finish, PROBE_SETTLE_MS);
    };
    const askLinks = (win: Window) => {
      asks++;
      win.postMessage({ type: "inspa:get-links", version: PROTOCOL_VERSION }, "*");
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(giveUp);
      if (settle !== undefined) clearTimeout(settle);
      if (again !== undefined) clearTimeout(again);
    };
  }, [url, links, audit, timeoutMs]);

  return <iframe key={url} ref={frame} className="ip-canvas-scan" data-testid="canvas-probe" src={url} title="Reading the page" aria-hidden="true" tabIndex={-1} />;
}
