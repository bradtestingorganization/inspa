/**
 * The canvas's first run (#1374). With no `.inspa/workspace.json` the canvas is laid out from
 * the app's routes (./canvasAutoLayout.ts); nothing is guessed silently, so:
 *
 *  - `FirstRunBar` says what was laid out ("Laid out 9 screens in 3 sections from your routes"),
 *    with Undo (back to the canvas as it was) and a close button.
 *  - `LinkScan` then asks each page for the pages it links to (`inspa:get-links`, answered by
 *    the overlay in the app), one page at a time in one hidden frame, so no screen needs a live
 *    frame for it. The canvas turns the answers into arrows and into example screens for routes
 *    with parameters, and the bar says what it added.
 */
import { useEffect, useRef, useState } from "react";
import type { PageLinks } from "./canvasAutoLayout.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { Icon } from "./Icon.js";
import { parsePageLinks, PROTOCOL_VERSION } from "./protocol.js";

export interface FirstRunInfo {
  /** The canvas before the layout: what Undo goes back to. */
  before: WorkspaceDoc;
  /** How many screens and sections were laid out. */
  screens: number;
  sections: number;
  /** The link scan: `pending` until every page was asked for its links. */
  scan: "pending" | "done";
  /** What the link scan added: arrows between screens, and screens for routes with parameters. */
  arrows?: number;
  examples?: number;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "Laid out 9 screens in 3 sections from your routes." and what the link scan added. */
export function firstRunText(info: FirstRunInfo): string {
  const laid = `Laid out ${count(info.screens, "screen")} in ${count(info.sections, "section")} from your routes.`;
  if (info.scan === "pending") return `${laid} Looking for links between them…`;
  const added = [info.examples ? `added ${count(info.examples, "screen")} from links` : "", info.arrows ? `drew ${count(info.arrows, "arrow")} from links` : ""].filter(Boolean).join(" and ");
  return added ? `${laid} Then ${added}.` : laid;
}

export function FirstRunBar({ info, onUndo, onDismiss }: { info: FirstRunInfo; onUndo: () => void; onDismiss: () => void }) {
  return (
    <div className="ip-canvas-notice" role="status" data-testid="canvas-first-run" data-scan={info.scan}>
      <span>{firstRunText(info)}</span>
      <button type="button" className="ip-link-btn" aria-label="Undo the layout" title="Go back to the canvas as it was, with one screen" onClick={onUndo}>
        Undo
      </button>
      <span className="ip-topbar-spacer" />
      <button type="button" className="ip-icon-btn" aria-label="Close the layout note" title="Close" onClick={onDismiss}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/** How long a page gets to load and answer before the scan moves on (ms). */
export const SCAN_PAGE_TIMEOUT_MS = 6000;
/** A page is asked again after this long, until two answers in a row agree: lists that render after a fetch are caught (ms). */
export const SCAN_SETTLE_MS = 300;
/** Most times one page is asked. */
const SCAN_MAX_ASKS = 4;

function urlFor(appUrl: string, route: string): string {
  try {
    return new URL(route, appUrl).toString();
  } catch {
    return appUrl;
  }
}

export interface LinkScanProps {
  appUrl: string;
  /** The pages to ask, in order. */
  paths: string[];
  /** More pages to ask, given the answers so far (real URLs found for routes with parameters). */
  follow?: (pages: PageLinks) => string[];
  /** Most pages asked in all. */
  max?: number;
  onDone: (pages: PageLinks) => void;
}

/**
 * Asks each page for its links, one at a time, in one hidden frame. A page that doesn't answer
 * (no overlay in it, or it failed to load) is skipped after `SCAN_PAGE_TIMEOUT_MS`.
 */
export function LinkScan({ appUrl, paths, follow, max = 48, onDone }: LinkScanProps) {
  const [queue, setQueue] = useState(() => [...new Set(paths)].slice(0, max));
  const [at, setAt] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const pages = useRef<PageLinks>({});
  const live = useRef({ follow, onDone });
  live.current = { follow, onDone };
  const path = queue[at];

  useEffect(() => {
    if (path === undefined) {
      live.current.onDone(pages.current);
      return;
    }
    let asks = 0;
    let last: string | null = null;
    let again: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      const more = (live.current.follow?.(pages.current) ?? []).filter((p) => !queue.includes(p));
      if (more.length) setQueue((q) => [...q, ...more.filter((p) => !q.includes(p))].slice(0, max));
      setAt((i) => i + 1);
    };
    const ask = () => {
      asks++;
      frame.current?.contentWindow?.postMessage({ type: "inspa:get-links", version: PROTOCOL_VERSION }, "*");
    };
    const giveUp = setTimeout(next, SCAN_PAGE_TIMEOUT_MS);
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: unknown; version?: unknown; links?: unknown; nav?: unknown } | null;
      if (!msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION || e.source !== frame.current?.contentWindow) return;
      if (msg.type === "inspa:ready") {
        if (!asks) ask();
      } else if (msg.type === "inspa:links") {
        const found = { links: parsePageLinks(msg.links), nav: parsePageLinks(msg.nav) };
        pages.current = { ...pages.current, [path]: found };
        const key = JSON.stringify(found);
        if (key === last || asks >= SCAN_MAX_ASKS) {
          clearTimeout(giveUp);
          next();
        } else {
          last = key;
          again = setTimeout(ask, SCAN_SETTLE_MS);
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(giveUp);
      if (again !== undefined) clearTimeout(again);
    };
    // One page at a time: only the page being asked restarts this.
  }, [path, at]);

  if (path === undefined) return null;
  return <iframe key={at} ref={frame} className="ip-canvas-scan" data-testid="canvas-link-scan" data-path={path} src={urlFor(appUrl, path)} title="Looking for links" aria-hidden="true" tabIndex={-1} />;
}
