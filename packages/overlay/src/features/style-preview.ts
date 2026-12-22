/**
 * Style inspector previews (#189): `inspa:style-preview` previews the inspector's pending changes
 * for one element with a temporary attribute and an injected `!important` rule (never the app's
 * inline style), and answers with a fresh `inspa:computed-style`. Design mode's
 * `inspa:discard-preview` drops them all (`dropAll`). The design check (#1376, ../check.ts)
 * borrows the same sheet to preview a mark's fix (`previewFix`).
 */
import { OVERLAY_ATTRIBUTE, PREVIEW_ATTRIBUTE, SRC_ATTRIBUTE, USAGE_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { MessageHandlers } from "../features.js";
import { CHECK_FIX_PROPERTIES, type StyleChange } from "../protocol.js";
import { stampedElements } from "../selection-key.js";
import { previewCss } from "../styles.js";

export type StylePreviews = ReturnType<typeof installStylePreview>;

export function installStylePreview(ctx: OverlayContext) {
  const { doc, layer, schedule, postComputed, perfMark } = ctx;
  /** Style-inspector previews by `src` (#189). */
  const previews = new Map<string, { id: string; els: Element[]; css: string }>();
  let previewSeq = 0;
  let previewStyle: HTMLStyleElement | null = null;

  function renderPreviews() {
    const css = [...previews.values()]
      .map((p) => p.css)
      .filter(Boolean)
      .join("\n");
    if (!css) {
      previewStyle?.remove();
      previewStyle = null;
      return;
    }
    if (!previewStyle) {
      previewStyle = doc.createElement("style");
      previewStyle.setAttribute(OVERLAY_ATTRIBUTE, "preview");
      layer.appendChild(previewStyle);
    }
    previewStyle.textContent = css;
  }

  function dropPreview(src: string) {
    const p = previews.get(src);
    if (!p) return;
    for (const el of p.els) if (el.getAttribute(PREVIEW_ATTRIBUTE) === p.id) el.removeAttribute(PREVIEW_ATTRIBUTE);
    previews.delete(src);
  }

  function computedFor(src: string) {
    const selected = ctx.selected;
    const el = selected && selected.getAttribute(SRC_ATTRIBUTE) === src ? selected : previews.get(src)?.els[0];
    if (el) postComputed(el);
    schedule(); // the box may have changed size
  }

  /** Preview the inspector's changes for `src` (one use of it with `usage`), replacing its previous preview (`[]` drops it). */
  function previewStyles(src: string, changes: readonly StyleChange[], usage?: string) {
    const selected = ctx.selected;
    dropPreview(src);
    const els = stampedElements(doc).filter((e) => e.getAttribute(SRC_ATTRIBUTE) === src && (!usage || e.getAttribute(USAGE_ATTRIBUTE) === usage));
    if (selected && selected.isConnected && selected.getAttribute(SRC_ATTRIBUTE) === src && !els.includes(selected)) els.push(selected);
    const id = `p${++previewSeq}`;
    const css = previewCss(id, changes);
    if (els.length && css) {
      for (const el of els) el.setAttribute(PREVIEW_ATTRIBUTE, id);
      previews.set(src, { id, els, css });
    }
    renderPreviews();
    perfMark("inspa:preview-applied"); // speed budget (#742): Inspector change → preview
    computedFor(src);
  }

  function dropInspectorPreviews() {
    const srcs = [...previews.keys()];
    // #1783: the elements that showed a preview, whatever their stamp says now. A hot update can move
    // the previewed element (an agent saved a line above it): its stamp is no longer the `src` the preview
    // was made for, and a computed style asked for by that `src` would never be sent, so the Inspector
    // (and the next keyboard nudge) would go on from the dropped preview's value.
    const shown = new Set(srcs.flatMap((src) => previews.get(src)?.els ?? []));
    for (const src of srcs) dropPreview(src);
    renderPreviews();
    const selected = ctx.selected;
    const posted = new Set<Element>();
    for (const el of [...ctx.extras, ...(selected ? [selected] : [])]) {
      if (!shown.has(el) || !el.isConnected) continue;
      postComputed(el);
      posted.add(el);
    }
    for (const src of srcs) {
      const el = selected && selected.getAttribute(SRC_ATTRIBUTE) === src ? selected : undefined;
      if (!el || !posted.has(el)) computedFor(src);
    }
    schedule();
  }

  /** Design check (#1376): what the Inspector was previewing on the element whose fix is previewed now. */
  let checkPrior: { src: string; was: { id: string; els: Element[]; css: string } | undefined } | null = null;
  /** Preview a design check mark's fix on these elements of `src`; `null` restores what the page showed before. */
  function previewFix(t: { src: string; els: Element[]; change: StyleChange } | null) {
    if (checkPrior) {
      dropPreview(checkPrior.src);
      const was = checkPrior.was;
      if (was) {
        for (const el of was.els) if (el.isConnected) el.setAttribute(PREVIEW_ATTRIBUTE, was.id);
        previews.set(checkPrior.src, was);
      }
      checkPrior = null;
    }
    if (t) {
      checkPrior = { src: t.src, was: previews.get(t.src) };
      dropPreview(t.src);
      const id = `p${++previewSeq}`;
      const css = previewCss(id, [t.change], CHECK_FIX_PROPERTIES);
      if (css) {
        for (const el of t.els) el.setAttribute(PREVIEW_ATTRIBUTE, id);
        previews.set(t.src, { id, els: t.els, css });
      }
    }
    renderPreviews();
    schedule(); // the box may have changed size
  }

  const onMessage: MessageHandlers = {
    "inspa:style-preview": (data) => {
      if (typeof data.src === "string" && Array.isArray(data.changes)) previewStyles(data.src, data.changes, data.usage);
    },
  };

  return {
    onMessage,
    /** Drop every inspector preview and re-post the computed styles. */
    dropAll: dropInspectorPreviews,
    previewFix,
  };
}
