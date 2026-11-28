/**
 * Page audit (#351): `inspa:get-audit` (`on`) answers `inspa:audit` (../audit.ts) to the asking
 * origin, and again after DOM changes or a style/class change while it is on.
 *
 * client.ts calls `schedule` from its own MutationObserver; install this after that observer is
 * created, so the two keep notifying in the same order.
 */
import { readAudit } from "../audit.js";
import { AUDIT_SETTLE_MS, OVERLAY_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { MessageHandlers } from "../features.js";
import { PROTOCOL_VERSION } from "../protocol.js";

export type Audit = ReturnType<typeof installAudit>;

/** `check`: the design check (#1376, ../check.ts); while it previews a fix the page's styles are not its own. */
export function installAudit({ win, doc, layer, post }: OverlayContext, check: { readonly previewing: boolean }) {
  // Page audit (#351): who asked (null = off) and the pending re-send.
  let auditOrigin: string | null = null;
  let auditTimer: ReturnType<typeof setTimeout> | undefined;
  /** An audit came due while a design check fix was previewed (#1376): it runs when the preview ends. */
  let auditHeld = false;

  /** Send `inspa:audit` to the origin that asked for it (#351). */
  function postAudit() {
    if (auditTimer !== undefined) clearTimeout(auditTimer);
    auditTimer = undefined;
    if (auditOrigin === null || !doc.body) return;
    if (check.previewing) {
      auditHeld = true; // a fix is being previewed (#1376): read the page when it shows its own styles again
      return;
    }
    const { elements, truncated } = readAudit(doc, win);
    post(
      { type: "inspa:audit", version: PROTOCOL_VERSION, url: String(win.location?.href ?? ""), elements, ...(truncated ? { truncated: true } : {}) },
      auditOrigin || undefined,
    );
  }

  function scheduleAudit() {
    if (auditOrigin === null) return;
    if (auditTimer !== undefined) clearTimeout(auditTimer);
    auditTimer = setTimeout(postAudit, AUDIT_SETTLE_MS);
  }

  const MO = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  // Fast Refresh patches an element in place when only its inline style or className changes (same
  // source location, no childList change), so the overlay's main observer never fires. While the audit
  // is on, watch style/class too and re-run only the audit for them (#351).
  const auditObserver =
    typeof MO === "function"
      ? new MO((records: MutationRecord[]) => {
          if (records.some((r) => !(r.target as Element).closest?.(`[${OVERLAY_ATTRIBUTE}]`) && r.target !== layer)) scheduleAudit();
        })
      : null;
  function watchAudit(on: boolean) {
    if (!auditObserver) return;
    auditObserver.disconnect();
    if (on) auditObserver.observe(doc.documentElement ?? doc, { subtree: true, attributes: true, attributeFilter: ["style", "class"] });
  }

  const onMessage: MessageHandlers = {
    "inspa:get-audit": (data, e) => {
      // Only source locations and computed colours/sizes: to the asking origin when it has one.
      if (data.on === true) {
        auditOrigin = typeof e.origin === "string" && /^https?:\/\/[^/]+$/.test(e.origin) ? e.origin : "";
        watchAudit(true);
        postAudit();
      } else {
        auditOrigin = null;
        watchAudit(false);
        if (auditTimer !== undefined) clearTimeout(auditTimer);
        auditTimer = undefined;
      }
    },
  };

  return {
    onMessage,
    /** The DOM changed: re-send the audit once things settle (when it is on). */
    schedule: scheduleAudit,
    /** The design check stopped previewing a fix (#1376): run the audit that was held back, if any. */
    resume() {
      if (auditHeld) {
        auditHeld = false;
        scheduleAudit();
      }
    },
    disconnect() {
      auditObserver?.disconnect();
    },
    dispose() {
      if (auditTimer !== undefined) clearTimeout(auditTimer);
    },
  };
}
