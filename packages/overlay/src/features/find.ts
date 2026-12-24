/**
 * Selecting by something other than a click: `inspa:select-src` selects a call site or source
 * location (#210), or every instance of some call sites at once (#338); `inspa:select-matching`
 * selects every element matching the primary (#445, ../matching.ts) as one multi-selection.
 *
 * client.ts reads `matchingNote` when it posts `inspa:select`.
 */
import type { OverlayContext } from "../context.js";
import type { MessageHandlers } from "../features.js";
import { type MatchScope, findMatching, parseMatchScope } from "../matching.js";
import { MAX_SELECTION, PROTOCOL_VERSION } from "../protocol.js";
import { findAllByUsage, findBySrc } from "../selection-key.js";

export type Finds = ReturnType<typeof installFind>;

export function installFind(ctx: OverlayContext) {
  const { doc, post, select, selectAll } = ctx;
  /** `inspa:select-src` (#210): select a call site or source location, preferring the call site stamp. */
  function selectSrc(src: string, stay: boolean) {
    const el = findBySrc(doc, src);
    if (!el) {
      post({ type: "inspa:select-missing", version: PROTOCOL_VERSION, src });
      return;
    }
    try {
      if (!stay) el.scrollIntoView({ block: "center", inline: "nearest" });
    } catch {
      // No layout (e.g. a test DOM): selecting still works.
    }
    select(el);
  }

  /** Find instances (#338): select every element rendered from these call sites at once. */
  function selectInstances(src: string, srcs: string[]) {
    const els = findAllByUsage(doc, srcs);
    if (!els.length) {
      post({ type: "inspa:select-missing", version: PROTOCOL_VERSION, src });
      return;
    }
    selectAll(els);
  }

  /** Select matching (#445): what the `inspa:select` answering `inspa:select-matching` carries. */
  let matchingNote: { scope: MatchScope; total: number } | null = null;
  /** `inspa:select-matching` (#445): every element matching the primary (../matching.ts), as one multi-selection. */
  function selectMatching(scope: MatchScope) {
    const seed = ctx.selected;
    if (!seed || ctx.mode === "comment") return;
    const found = findMatching(seed, scope);
    // The seed stays the primary (the last one), and stays selected even past MAX_SELECTION.
    const others = found.filter((el) => el !== seed);
    matchingNote = { scope, total: others.length + 1 };
    try {
      selectAll([...others.slice(0, MAX_SELECTION - 1), seed], false);
    } finally {
      matchingNote = null;
    }
  }

  const onMessage: MessageHandlers = {
    "inspa:select-src": (data) => {
      if (typeof data.src === "string" && data.src) {
        const srcs = Array.isArray(data.srcs) ? data.srcs.filter((x: unknown): x is string => typeof x === "string") : null;
        if (srcs) selectInstances(data.src, srcs);
        else selectSrc(data.src, data.stay === true);
      }
    },
    "inspa:select-matching": (data) => selectMatching(parseMatchScope(data.scope)),
    // Ink v8 (one canvas): the element at a point, for the canvas to focus that screen with it selected.
    "inspa:hit-test": (data) => {
      if (typeof data.x !== "number" || typeof data.y !== "number" || typeof data.id !== "string") return;
      let el: Element | null;
      try {
        el = doc.elementFromPoint(data.x, data.y);
      } catch {
        el = null;
      }
      const stamped = el?.closest("[data-inspa-src]") ?? null;
      const src = stamped?.getAttribute("data-inspa-src") ?? null;
      const comp = stamped?.getAttribute("data-inspa-component") ?? null;
      post({ type: "inspa:hit", version: PROTOCOL_VERSION, id: data.id, src, label: comp ? `<${comp}>` : (stamped?.tagName.toLowerCase() ?? null) });
    },
  };

  return {
    onMessage,
    /** Set while `inspa:select-matching` is selecting: what its `inspa:select` carries. */
    get matchingNote(): { scope: MatchScope; total: number } | null {
      return matchingNote;
    },
  };
}
