/**
 * Spread's bracket (FR-7; master doc › E04 Frames, the "FR-7 Spread" card): above each screen whose states are spread
 * out side by side, a bracket spans the row with "Spread · Invoices · 4 states" on its line and Collapse ⇧S at its
 * right end, which folds the states back into the one frame (`FrameCommands.collapseStates`, the same as ⇧S on the
 * selected screen and "Collapse states" in its state menu). Drawn on the kit's `.v-spread` (@inspa/kit/frame.css) in
 * the world layer, so it moves with the frames; `--k-zoom` keeps its line, label and button their size on screen.
 */
import "@inspa/kit/frame.css";
import { keyText } from "../keyText.js";
import "./frame-spread.css";
import { useMemo } from "react";
import { useDoc, useView } from "../stores.js";
import { COMING_SOON } from "./commands.js";
import { useFrameCommands } from "./facts.js";
import { collapseLabel, SPREAD_LIFT, spreadLabel, spreadRows } from "./spread.js";

export function SpreadBracket() {
  const frames = useDoc((d) => d.frames);
  const simple = useView((s) => s.depth === "draft");
  const commands = useFrameCommands();
  const rows = useMemo(() => spreadRows(frames), [frames]);
  if (!rows.length) return null;
  const collapse = commands.collapseStates;
  return (
    <>
      {rows.map((r) => (
        <div
          key={r.screen}
          className="v-spread ed-spread"
          role="group"
          aria-label={spreadLabel(r, simple)}
          data-testid="editor-spread"
          data-spread={r.screen}
          style={{ left: r.x, width: r.w, top: `calc(${r.y}px - ${SPREAD_LIFT} * var(--v-px))` }}
        >
          <span className="t">{spreadLabel(r, simple)}</span>
          <button
            type="button"
            data-testid="editor-spread-collapse"
            aria-disabled={collapse ? undefined : true}
            title={collapse ? undefined : COMING_SOON}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => collapse?.(r.screen)}
          >
            {collapseLabel(simple)}
            {!simple && <kbd>{keyText("⇧S")}</kbd>}
          </button>
        </div>
      ))}
    </>
  );
}
