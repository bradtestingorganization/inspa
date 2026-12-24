/**
 * Styles for the variant board (#188): `inspa:inspect` asks for one element's computed styles
 * (and accessibility facts, #281); the overlay answers `inspa:styles` to the asking origin only.
 */
import { readA11yFacts } from "../a11y.js";
import { INSPECT_WAIT_MS, SRC_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import { readStyles } from "../element.js";
import type { OverlayFeature } from "../features.js";
import { type InspectMessage, PROTOCOL_VERSION, type StylesMessage } from "../protocol.js";
import { findForInspect } from "../selection-key.js";
import { readPanelStyles, readSizingContext, readStyleScope } from "../styles.js";

export function installInspect({ win, doc, post }: OverlayContext): OverlayFeature {
  /** Answer `inspa:inspect` (#188) to the asking origin, retrying while the app renders. */
  const inspectTimers = new Set<ReturnType<typeof setTimeout>>();
  function inspect(req: InspectMessage, origin: string) {
    if (typeof origin !== "string" || !/^https?:\/\/[^/]+$/.test(origin)) return; // styles go to a real origin only
    const started = Date.now();
    const attempt = () => {
      const el = findForInspect(doc, req);
      if (!el && Date.now() - started < INSPECT_WAIT_MS) {
        const t = setTimeout(() => {
          inspectTimers.delete(t);
          attempt();
        }, 150);
        inspectTimers.add(t);
        return;
      }
      const styles = el ? readStyles(el) : undefined;
      // How it is sized: what its CSS says, and what of its box that leaves out.
      try {
        if (el && styles) Object.assign(styles, readPanelStyles(el, win), readSizingContext(el, win));
      } catch {
        /* the computed values stand */
      }
      let a11y: ReturnType<typeof readA11yFacts> | undefined;
      try {
        a11y = el ? readA11yFacts(el, win) : undefined;
      } catch {
        a11y = undefined;
      }
      let scoped: ReturnType<typeof readStyleScope>;
      try {
        scoped = el ? readStyleScope(el) : undefined;
      } catch {
        scoped = undefined;
      }
      const msg: StylesMessage = {
        type: "inspa:styles",
        version: PROTOCOL_VERSION,
        requestId: String(req.requestId ?? ""),
        found: !!el,
        ...(el ? { src: el.getAttribute(SRC_ATTRIBUTE) ?? "" } : {}),
        ...(styles ? { styles } : {}),
        ...(a11y ? { a11y } : {}),
        ...(scoped ? { scoped } : {}),
      };
      post(msg, origin);
    };
    attempt();
  }

  return {
    onMessage: { "inspa:inspect": (data, e) => inspect(data, e.origin) },
    dispose() {
      for (const t of inspectTimers) clearTimeout(t);
    },
  };
}
