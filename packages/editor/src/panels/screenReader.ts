/**
 * A screen's audit facts when its frame is not running live (#1225). At the zoom the first open fits to, every frame
 * is a snapshot tile with no page to ask, so the Checks panel and the rail's badge had nothing to read. For such a
 * screen this loads its page in a hidden iframe at the frame's size (in the viewport but transparent, inert and
 * hidden from assistive tech, so the browser doesn't throttle it), asks it `inspa:get-audit` once it says ready, and
 * removes it. One screen at a time; an answer is kept for a short while so the panel and the rail's sweep share it.
 */
import { PROTOCOL_VERSION } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";

/** How long a hidden page may take to load and answer. */
const READ_MS = 20_000;
/** How long the page must stay quiet after an answer before it is taken. */
const SETTLE_MS = 1000;
/** How long an answer is reused. */
const FRESH_MS = 15_000;

const cache = new Map<string, { at: number; elements: unknown[] }>();
let queue: Promise<unknown> = Promise.resolve();

function load(f: Frame & { src: string }, origin: string): Promise<unknown[] | null> {
  return new Promise((resolve) => {
    const iframe = document.createElement("iframe");
    iframe.src = f.src;
    iframe.title = "";
    iframe.tabIndex = -1;
    iframe.setAttribute("aria-hidden", "true");
    iframe.setAttribute("inert", "");
    iframe.dataset.inspaReader = "";
    Object.assign(iframe.style, {
      position: "fixed",
      left: "0",
      top: "0",
      width: `${Math.max(320, f.w)}px`,
      height: `${Math.max(320, f.h)}px`,
      border: "0",
      opacity: "0",
      pointerEvents: "none",
      zIndex: "-1",
    });
    const bridge = createBridge(window, () => iframe.contentWindow, origin);
    let asking: ReturnType<typeof setInterval> | undefined;
    const done = (els: unknown[] | null) => {
      clearTimeout(timer);
      clearTimeout(settle);
      clearInterval(asking);
      off();
      bridge.post({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false });
      bridge.close();
      iframe.remove();
      resolve(els);
    };
    const ask = () => bridge.post({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    // The overlay can be up before the app has rendered: while the audit is on, the page sends it again after each
    // change, so the answer taken is the last one once the page has been quiet for a moment.
    let latest: unknown[] | null = null;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const off = bridge.onMessage((m) => {
      if (m.type === "inspa:audit") {
        latest = m.elements;
        clearInterval(asking);
        clearTimeout(settle);
        settle = setTimeout(() => done(latest), SETTLE_MS);
      } else if (m.type === "inspa:ready") ask();
    });
    // The page says ready when its overlay is up; asking again now and then covers a ready that came before we listened.
    iframe.addEventListener("load", () => {
      ask();
      if (latest === null) asking = setInterval(ask, 1000);
    });
    const timer = setTimeout(() => done(latest), READ_MS);
    document.body.appendChild(iframe);
  });
}

/** The audit facts of a screen with no live frame, or null when it has no page or didn't answer. */
export function readHidden(f: Frame): Promise<unknown[] | null> {
  if (f.draft || !f.src) return Promise.resolve(null);
  const src = f.src;
  const origin = frameOrigin(src, location.href);
  if (!origin) return Promise.resolve(null);
  const key = `${src}|${f.w}x${f.h}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return Promise.resolve(hit.elements);
  const next = queue.then(async () => {
    const again = cache.get(key);
    if (again && Date.now() - again.at < FRESH_MS) return again.elements;
    const els = await load({ ...f, src }, origin);
    if (els) cache.set(key, { at: Date.now(), elements: els });
    return els;
  });
  queue = next.catch(() => null);
  return next;
}

/** A Fix changed the source: answers read before it are stale. */
export function forgetHidden(): void {
  cache.clear();
}
