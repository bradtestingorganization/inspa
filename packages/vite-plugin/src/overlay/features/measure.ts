/**
 * Measure and redlines (#280): with a selection, holding Alt while hovering another element draws
 * redlines between the two boxes (labelled with spacing tokens or "off-scale"), hovering a
 * padding / gap region labels its token, and `inspa:measure` reports what is shown.
 * `inspa:grid` shows the layout grid / baseline overlay. Math: ../measure.ts.
 *
 * client.ts owns the event listeners: it tracks the pointer (`ctx.pointer`), reports Alt going down
 * or up (`altChanged`), and calls `render` on every overlay frame.
 *
 * The labels are the canvas kit's `.k-measure` (#63, @inspa/kit/canvas.css: `--measure` pink, white mono 10,
 * 16 px tall) and the padding / gap tint is its `.k-pad` (`--measure-soft`). Every label is pink, as the master
 * doc's "Blue is you" board draws measurements: an off-scale value says so in its text (and `data-off-scale`),
 * not in another colour, since orange is the Note colour (comment pins).
 */
import { BASELINE_COLOR, GRID_COLOR, OVERLAY_ATTRIBUTE, REDLINE, SRC_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { SpacingToken } from "../design.js";
import type { MessageHandlers } from "../features.js";
import { type Redline, type SpacingRegion, gridColumns, matchSpacing, measureBoxes, readGridSpec, spacingLabel, spacingRegionAt } from "../measure.js";
import { type MeasureMessage, PROTOCOL_VERSION } from "../protocol.js";
import { px, readSpacingScale, sidesOf } from "../styles.js";

export type Measure = ReturnType<typeof installMeasure>;

/** A `.k-measure` label's height (canvas.css), to centre it on a vertical redline. */
const LABEL_HEIGHT = 16;
/** How a shown label is displayed (the kit's own display, set inline so it can be toggled with `none`). */
const LABEL_SHOWN = "inline-flex";

/** `busy`: a design-mode drag or an in-place text edit is going on, so nothing is measured. */
export function installMeasure(ctx: OverlayContext, busy: { dragging(): boolean; editingText(): boolean }) {
  const { win, doc, layer, post, schedule } = ctx;
  // Measure (#280): redlines with labels, the padding/gap region under the pointer, the grid overlay.
  const gridLayer = doc.createElement("div");
  gridLayer.setAttribute(OVERLAY_ATTRIBUTE, "grid");
  gridLayer.style.cssText = "position:absolute;inset:0;display:none;pointer-events:none;overflow:hidden;";
  const baselineLayer = doc.createElement("div");
  baselineLayer.setAttribute(OVERLAY_ATTRIBUTE, "baseline");
  baselineLayer.style.cssText = "position:absolute;inset:0;pointer-events:none;";
  gridLayer.append(baselineLayer);
  const gridCols: HTMLDivElement[] = [];
  layer.prepend(gridLayer);
  const regionBox = doc.createElement("div");
  regionBox.setAttribute(OVERLAY_ATTRIBUTE, "spacing-region");
  regionBox.className = "k-pad";
  regionBox.style.cssText = "display:none;";
  layer.append(regionBox);
  const redlines: Array<{ line: HTMLDivElement; label: HTMLDivElement }> = [];
  let gridOn = false;
  /** The spacing scale while Alt is held (read once per press). */
  let measureScale: SpacingToken[] | null = null;
  /** The last `inspa:measure` posted, as JSON, so it is only sent when it changes. */
  let lastMeasure = "null";

  function redline(i: number) {
    while (redlines.length <= i) {
      const line = doc.createElement("div");
      line.setAttribute(OVERLAY_ATTRIBUTE, "redline");
      line.style.cssText = `position:absolute;display:none;pointer-events:none;background:${REDLINE};`;
      const label = doc.createElement("div");
      label.setAttribute(OVERLAY_ATTRIBUTE, "redline-label");
      label.className = "k-measure";
      label.style.cssText = "display:none;white-space:nowrap;";
      layer.append(line, label);
      redlines.push({ line, label });
    }
    return redlines[i]!;
  }

  /** The padding side or child gap of `el` under the pointer (#280). */
  function regionOf(el: Element): SpacingRegion | null {
    const pointer = ctx.pointer;
    if (!pointer) return null;
    const cs = win.getComputedStyle(el);
    const display = cs.display || "";
    const flowing = /flex|grid/.test(display);
    const gapOf = (v: string) => (v === "normal" ? 0 : px(v));
    const r = el.getBoundingClientRect();
    return spacingRegionAt(
      {
        box: { left: r.left, top: r.top, width: r.width, height: r.height },
        border: {
          top: px(cs.getPropertyValue("border-top-width")),
          right: px(cs.getPropertyValue("border-right-width")),
          bottom: px(cs.getPropertyValue("border-bottom-width")),
          left: px(cs.getPropertyValue("border-left-width")),
        },
        padding: sidesOf(cs, "padding"),
        ...(flowing
          ? {
              gap: { row: gapOf(cs.getPropertyValue("row-gap")), column: gapOf(cs.getPropertyValue("column-gap")) },
              children: Array.from(el.children)
                .map((c) => c.getBoundingClientRect())
                .filter((c) => c.width > 0 || c.height > 0)
                .map((c) => ({ left: c.left, top: c.top, width: c.width, height: c.height })),
            }
          : {}),
      },
      pointer.x,
      pointer.y,
    );
  }

  /** Measure mode (#280): Alt held with a selection, hovering an element. */
  function renderMeasure() {
    const selected = ctx.selected;
    const hovered = ctx.hovered;
    const pointer = ctx.pointer;
    const on =
      ctx.altHeld && ctx.mode !== "comment" && !busy.dragging() && !busy.editingText() && !!selected && selected.isConnected && !!hovered && hovered.isConnected;
    let lines: Redline[] = [];
    let region: SpacingRegion | null = null;
    let measure: MeasureMessage["measure"] = null;
    if (on) {
      measureScale ??= readSpacingScale(win);
      const box = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      };
      if (hovered !== selected) lines = measureBoxes(box(selected!), box(hovered!), measureScale);
      region = regionOf(hovered!);
      if (region) {
        const m = matchSpacing(region.px, measureScale);
        const side = region.kind === "padding" ? region.side : "top";
        measure = { kind: "spacing", src: hovered!.getAttribute(SRC_ATTRIBUTE) ?? "", region: region.kind, line: { side, ...m } };
      } else if (lines.length) {
        measure = {
          kind: "distance",
          from: selected!.getAttribute(SRC_ATTRIBUTE) ?? "",
          to: hovered!.getAttribute(SRC_ATTRIBUTE) ?? "",
          lines: lines.map(({ side, px: v, token, offScale, nearest }) => ({ side, px: v, offScale, ...(token ? { token } : {}), ...(nearest ? { nearest } : {}) })),
        };
      }
    }
    lines.forEach((l, i) => {
      const { line, label } = redline(i);
      const horizontal = l.y1 === l.y2;
      line.style.display = "block";
      line.style.left = `${Math.min(l.x1, l.x2) - (horizontal ? 0 : 0.5)}px`;
      line.style.top = `${Math.min(l.y1, l.y2) - (horizontal ? 0.5 : 0)}px`;
      line.style.width = horizontal ? `${Math.abs(l.x2 - l.x1)}px` : "1px";
      line.style.height = horizontal ? "1px" : `${Math.abs(l.y2 - l.y1)}px`;
      label.textContent = spacingLabel(l);
      label.setAttribute("data-off-scale", l.offScale ? "true" : "false");
      label.style.display = LABEL_SHOWN;
      // Above a horizontal line with a 4 px gap; beside a vertical one, centred on it.
      label.style.left = `${(l.x1 + l.x2) / 2 + (horizontal ? 0 : 4)}px`;
      label.style.top = `${(l.y1 + l.y2) / 2 - (horizontal ? LABEL_HEIGHT + 4 : LABEL_HEIGHT / 2)}px`;
    });
    for (let i = lines.length; i < redlines.length; i++) {
      redlines[i]!.line.style.display = "none";
      redlines[i]!.label.style.display = "none";
    }
    if (region && hovered && measure?.kind === "spacing") {
      // Token hover: tint the padding side (or the element, for a gap) and label it at the pointer.
      const r = hovered.getBoundingClientRect();
      const cs = win.getComputedStyle(hovered);
      const b = (s: string) => px(cs.getPropertyValue(`border-${s}-width`));
      let area = { left: r.left, top: r.top, width: r.width, height: r.height };
      if (region.kind === "padding") {
        const inner = { left: r.left + b("left"), top: r.top + b("top"), width: r.width - b("left") - b("right"), height: r.height - b("top") - b("bottom") };
        const p = region.px;
        area =
          region.side === "top"
            ? { ...inner, height: p }
            : region.side === "bottom"
              ? { ...inner, top: inner.top + inner.height - p, height: p }
              : region.side === "left"
                ? { ...inner, width: p }
                : { ...inner, left: inner.left + inner.width - p, width: p };
      }
      regionBox.style.display = "block";
      regionBox.style.left = `${area.left}px`;
      regionBox.style.top = `${area.top}px`;
      regionBox.style.width = `${area.width}px`;
      regionBox.style.height = `${area.height}px`;
      const { label } = redline(lines.length);
      const what = region.kind === "padding" ? `padding-${region.side}` : "gap";
      label.textContent = `${what} · ${spacingLabel(measure.line)}`;
      label.setAttribute("data-off-scale", measure.line.offScale ? "true" : "false");
      label.style.display = LABEL_SHOWN;
      label.style.left = `${(pointer?.x ?? area.left) + 12}px`;
      label.style.top = `${(pointer?.y ?? area.top) + 12}px`;
    } else {
      regionBox.style.display = "none";
    }
    const json = JSON.stringify(measure);
    if (json !== lastMeasure) {
      lastMeasure = json;
      post({ type: "inspa:measure", version: PROTOCOL_VERSION, measure });
    }
  }

  /** The layout grid / baseline overlay (#280), from the app's grid tokens or the defaults. */
  function renderGrid() {
    if (!gridOn) {
      gridLayer.style.display = "none";
      return;
    }
    const root = doc.documentElement ? win.getComputedStyle(doc.documentElement) : null;
    const spec = readGridSpec((name) => root?.getPropertyValue(name) ?? "", px(root?.fontSize) || 16);
    const width = doc.documentElement?.clientWidth || win.innerWidth || 0;
    const cols = gridColumns(width, spec);
    gridLayer.style.display = "block";
    gridLayer.setAttribute("data-columns", String(cols.length));
    gridLayer.setAttribute("data-baseline", String(spec.baseline));
    while (gridCols.length < cols.length) {
      const c = doc.createElement("div");
      c.setAttribute(OVERLAY_ATTRIBUTE, "grid-column");
      c.style.cssText = `position:absolute;top:0;bottom:0;pointer-events:none;background:${GRID_COLOR};border-left:1px solid ${REDLINE}33;border-right:1px solid ${REDLINE}33;box-sizing:border-box;`;
      gridLayer.append(c);
      gridCols.push(c);
    }
    gridCols.forEach((c, i) => {
      const col = cols[i];
      c.style.display = col ? "block" : "none";
      if (col) {
        c.style.left = `${col.left}px`;
        c.style.width = `${col.width}px`;
      }
    });
    const step = spec.baseline;
    baselineLayer.style.backgroundImage = `repeating-linear-gradient(to bottom, transparent 0, transparent ${step - 1}px, ${BASELINE_COLOR} ${step - 1}px, ${BASELINE_COLOR} ${step}px)`;
    // Rules stay on the page's baseline while it scrolls.
    baselineLayer.style.backgroundPosition = `0 ${-((win.scrollY || 0) % step)}px`;
  }

  const onMessage: MessageHandlers = {
    "inspa:grid": (data) => {
      gridOn = data.on === true;
      schedule();
    },
  };

  return {
    onMessage,
    render() {
      renderMeasure();
      renderGrid();
    },
    /** Alt went down or up: read the spacing scale again on the next measure. */
    altChanged() {
      measureScale = null;
    },
    /** Present mode (#331): hide the grid. */
    gridOff() {
      gridOn = false;
    },
  };
}
