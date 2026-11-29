/**
 * The connectors on the canvas (master doc › E05 Flow, FR-12 and FR-13): one SVG in the world layer, under the frames,
 * with an orthogonal route per arrow (connectors.ts), a white source dot and an arrowhead. The kind sets the stroke
 * (editor.css: solid, dashed, dotted, half strength); the selected frame's connectors are at full strength and the
 * rest at 35%, all at full with ⇧C. Labels show for the selected frame's connectors and with ⇧C.
 *
 * Routes are computed from the frames whenever the document moves them, never stored. Zoom never renders this:
 * strokes and dashes are sized with --ed-px in CSS; only crossing 15% (straight, unlabelled) or a step of the headers'
 * scale re-renders.
 */
import { memo, useMemo } from "react";
import { chromeScale, HEADER_ROOM, type Arrow, type Frame } from "../doc.js";
import { useView } from "../stores.js";
import { labelShown, labelText, layoutConnectors, STRAIGHT_BELOW_ZOOM, strengthOf } from "./connectors.js";

export const ConnectorLayer = memo(function ConnectorLayer({ frames, arrows }: { frames: readonly Frame[]; arrows: readonly Arrow[] }) {
  const straightLines = useView((s) => s.camera.zoom < STRAIGHT_BELOW_ZOOM);
  // The headers' height in canvas px, rounded up to a whole step of their scale: a re-route only when the zoom crosses
  // 100%, 50%, 33% or 25%, and never a route through a header that grew.
  const headerStep = useView((s) => Math.ceil(chromeScale(s.camera.zoom) - 1e-6));
  const selected = useView((s) => s.selected);
  const showAll = useView((s) => s.allConnectors);
  const layouts = useMemo(() => layoutConnectors(frames, arrows, straightLines, HEADER_ROOM * headerStep), [frames, arrows, straightLines, headerStep]);
  if (!layouts.length) return null;
  const ctx = { selectedFrame: selected, showAll, zoom: straightLines ? 0 : 1 };
  return (
    <>
      <svg className="ed-conn" aria-hidden="true" data-testid="editor-connectors" data-all={showAll ? "" : undefined}>
        <defs>
          {/* The arrowhead, in units of the stroke width, so it keeps its size on screen at any zoom. */}
          <marker id="ed-conn-head" viewBox="0 0 6 8" refX="6" refY="4" markerWidth="4" markerHeight="5.33" orient="auto" markerUnits="strokeWidth">
            <path className="ed-conn-head" d="M0 0 L6 4 L0 8 Z" />
          </marker>
        </defs>
        {layouts.map((c) => {
          // Strength needs only from, to and kind; an arrow without a kind is a flow step, as strong as a link.
          const strength = strengthOf({ ...c, kind: c.kind ?? "link" }, ctx);
          const start = c.points[0];
          return (
            <g key={c.id} className="ed-conn-c" data-kind={c.kind ?? undefined} style={{ opacity: strength }}>
              <path className="ed-conn-line" d={c.d} data-testid="editor-flow" data-from={c.from} data-to={c.to} data-strength={strength} />
              {start && !straightLines && <circle className="ed-conn-dot" cx={start.x} cy={start.y} />}
            </g>
          );
        })}
      </svg>
      {!straightLines &&
        layouts.map((c) =>
          c.kind && labelShown(c, ctx) ? (
            <span key={c.id} className="ed-conn-label" data-testid="editor-connector-label" style={{ left: c.label.x, top: c.label.y }}>
              {labelText({ text: c.text, kind: c.kind })}
            </span>
          ) : null,
        )}
    </>
  );
});
