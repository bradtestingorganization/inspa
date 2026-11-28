/**
 * Selection colours (#515): `inspa:selection-colours` scans the colours the selection and its
 * descendants use (../selectionColours.ts), answers `inspa:selection-colours-result`, and previews
 * swapping one colour for another inside the selection with a scoped `<style>`.
 */
import { COLOUR_SCOPE_ATTRIBUTE, OVERLAY_ATTRIBUTE, SRC_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { MessageHandlers } from "../features.js";
import type { ForceTheme } from "../force-theme.js";
import { PROTOCOL_VERSION, type SelectionColoursMessage, type SelectionColoursResultMessage } from "../protocol.js";
import { type ColourScan, previewColourCss, scanSelectionColours } from "../selectionColours.js";
import { sheetFile } from "../states.js";

/** `ft`: the app's stylesheets and root, as the forced states read them (../force-theme.ts). */
export function installSelectionColours(ctx: OverlayContext, ft: Pick<ForceTheme, "appRoot" | "appSheets">) {
  const { win, doc, layer, post } = ctx;
  /** Selection colours (#515): the last scan (its rules feed the preview) and the preview's `<style>`. */
  let colourScan: ColourScan | null = null;
  let colourStyle: HTMLStyleElement | null = null;
  function clearColourPreview() {
    colourStyle?.remove();
    colourStyle = null;
    for (const el of doc.querySelectorAll(`[${COLOUR_SCOPE_ATTRIBUTE}]`)) el.removeAttribute(COLOUR_SCOPE_ATTRIBUTE);
  }
  function scanColours(): ColourScan {
    const selected = ctx.selected;
    const el = selected && selected.isConnected ? selected : null;
    if (!el) return { colours: [], rules: [] };
    const inside = [el, ...el.querySelectorAll("*")].filter((e) => !e.closest(`[${OVERLAY_ATTRIBUTE}]`));
    const insideSet = new Set(inside);
    const outside = doc.body ? [...doc.body.querySelectorAll("*")].filter((e) => !insideSet.has(e) && !e.closest(`[${OVERLAY_ATTRIBUTE}]`)) : [];
    const rootStyle = win.getComputedStyle(doc.documentElement);
    const supports = (v: string) => {
      try {
        return !!v && ((win as unknown as { CSS?: { supports?: (p: string, v: string) => boolean } }).CSS?.supports?.("color", v) ?? false);
      } catch {
        return false;
      }
    };
    const root = ft.appRoot();
    return scanSelectionColours({
      sheets: ft.appSheets(),
      fileOf: (sheet) => sheetFile(sheet, root),
      inside,
      outside,
      isColourToken: (name) => supports(rootStyle.getPropertyValue(name).trim()),
      resolve: (c) => (c.startsWith("--") ? rootStyle.getPropertyValue(c).trim() : c),
      groupApplies: (g) => {
        const media = g.media?.mediaText;
        if (!media) return true;
        try {
          return win.matchMedia(media).matches;
        } catch {
          return true;
        }
      },
    });
  }
  function selectionColours(msg: SelectionColoursMessage, origin: string) {
    const selected = ctx.selected;
    if (msg.scan === true) {
      colourScan = scanColours();
      const src = selected?.getAttribute(SRC_ATTRIBUTE) ?? undefined;
      const answer: SelectionColoursResultMessage = { type: "inspa:selection-colours-result", version: PROTOCOL_VERSION, ...(src ? { src } : {}), colours: colourScan.colours };
      // Only file paths, selectors and colours: to the asking origin when it has one.
      post(answer, typeof origin === "string" && /^https?:\/\/[^/]+$/.test(origin) ? origin : undefined);
    }
    if (msg.preview === null) clearColourPreview();
    else if (msg.preview && typeof msg.preview === "object" && typeof msg.preview.from === "string" && typeof msg.preview.to === "string") {
      clearColourPreview();
      const el = selected && selected.isConnected ? selected : null;
      if (!el || !colourScan) return;
      const css = previewColourCss(colourScan, msg.preview.from, msg.preview.to, COLOUR_SCOPE_ATTRIBUTE);
      if (!css || /[<>]/.test(css)) return;
      el.setAttribute(COLOUR_SCOPE_ATTRIBUTE, "");
      colourStyle = doc.createElement("style");
      colourStyle.setAttribute(OVERLAY_ATTRIBUTE, "colours");
      colourStyle.textContent = css;
      layer.appendChild(colourStyle);
    }
  }

  const onMessage: MessageHandlers = {
    "inspa:selection-colours": (data, e) => selectionColours(data, e.origin),
  };

  return { onMessage };
}
