/**
 * Draw on the page (#734): the UI draws marks over the frame itself and asks `inspa:get-boxes`;
 * the overlay answers `inspa:boxes` with every visible stamped element's rect (../boxes.ts).
 *
 * The editor hit-tests and outlines on those boxes, so from the first ask on they are also sent, unasked, whenever the
 * page changed them: its data arrived, its stamps came in, a hot update or a preview was drawn, text was typed.
 */
import { collectMarkBoxes } from "../boxes.js";
import { OVERLAY_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { PROTOCOL_VERSION } from "../protocol.js";

/** Changed boxes are sent at most this often (a page that animates changes them on every frame). */
export const BOXES_EVERY_MS = 100;

const MOVES = ["scroll", "resize", "load", "transitionend", "animationend"] as const;

export function installDraw(ctx: OverlayContext): OverlayFeature {
  const { win, doc, post } = ctx;
  /** Who asked, and so hears of changes; null before the first ask. */
  let origin: string | null = null;
  /** The boxes last sent, to stay quiet when a change moved nothing. */
  let sent = "";
  let sentAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const send = (requestId: string, to: string): void => {
    const { boxes, truncated } = collectMarkBoxes(doc);
    const pending = ctx.stampsPending;
    const now = JSON.stringify([boxes, pending]);
    sentAt = Date.now();
    if (!requestId && now === sent) return;
    sent = now;
    post(
      {
        type: "inspa:boxes",
        version: PROTOCOL_VERSION,
        requestId,
        scrollX: win.scrollX || 0,
        scrollY: win.scrollY || 0,
        width: win.innerWidth || 0,
        height: win.innerHeight || 0,
        boxes,
        ...(truncated ? { truncated: true } : {}),
        ...(pending ? { pending: true } : {}),
      },
      to,
    );
  };
  // A timer, not an animation frame: the browser stops those in a frame that is off the screen.
  const changed = (): void => {
    if (origin === null || timer !== undefined) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (origin !== null) send("", origin);
      },
      Math.max(0, sentAt + BOXES_EVERY_MS - Date.now()),
    );
  };

  const own = (n: Node): boolean => !!(n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest(`[${OVERLAY_ATTRIBUTE}]`);
  const Observer = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  const observer = Observer ? new Observer((records) => records.some((r) => !own(r.target)) && changed()) : null;
  const watch = (): void => {
    observer?.observe(doc, { subtree: true, childList: true, characterData: true, attributes: true });
    for (const type of MOVES) win.addEventListener(type, changed, true);
  };

  return {
    onMessage: {
      "inspa:get-boxes": (data, e) => {
        // Draw on the page (#734): source locations and rects, to a real origin only (like inspect answers).
        if (typeof e.origin !== "string" || !/^https?:\/\/[^/]+$/.test(e.origin)) return;
        if (origin === null) watch();
        origin = e.origin;
        send(String(data.requestId ?? ""), origin);
      },
    },
    dispose() {
      clearTimeout(timer);
      observer?.disconnect();
      for (const type of MOVES) win.removeEventListener(type, changed, true);
    },
  };
}
