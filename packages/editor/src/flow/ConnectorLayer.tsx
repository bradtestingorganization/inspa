/**
 * The connectors on the canvas (master doc › E05 Flow, FR-12 and FR-13): one SVG in the world layer, under the frames,
 * with an orthogonal route per arrow (connectors.ts), a white source dot and an arrowhead. The kind sets the stroke
 * (editor.css: solid, dashed, dotted, half strength); the selected or hovered frame's connectors are at full strength
 * and the rest at 35%, all at full with ⇧C. Labels show for the selected frame's connectors, on a hovered connector
 * and with ⇧C.
 *
 * A press on a connector selects it (Canvas.tsx reads `data-connector`): it turns blue and its popover gives From, To
 * and Found, with Hide. Bundled connectors run closer than their hit strokes are wide, so the pointer hovers the line it
 * is nearest (`nearestConnector`) and that connector is drawn last, on top, so the press lands on it too; hidden connectors come back from the canvas menu (Show hidden connectors). While a frame is
 * dragged the routes follow it live (the view store's `dragging`), before the document has the move.
 *
 * Routes are computed from the frames whenever the document moves them, never stored. Zoom never renders this:
 * strokes and dashes are sized with --ed-px in CSS; only crossing 15% (straight, unlabelled) or a step of the headers'
 * scale re-renders.
 */
import { PROTOCOL_VERSION, type MarkBox, type TreeMessage } from "@inspa/protocol";
import { FROM_PREFIX } from "../present/presentSrc.js";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { chromeScale, HEADER_ROOM, type Arrow, type Frame } from "../doc.js";
import { sourceLabel } from "../frames/status.js";
import { iframeOf } from "../layers/LayersPanel.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";
import { elementBoxFor, elementOnCanvas, leadOf } from "./lead.js";
import { useCommands, useView, useViewApi } from "../stores.js";
import type { ConnectorZoom } from "./connectorZoom.js";
import { labelShown, labelText, layoutConnectors, nearestConnector, STRAIGHT_BELOW_ZOOM, strengthOf, type ConnectorLayout } from "./connectors.js";

export const ConnectorLayer = memo(function ConnectorLayer({
  frames,
  arrows,
  zoom: settled,
}: {
  frames: readonly Frame[];
  arrows: readonly Arrow[];
  /** The settled zoom (connectorZoom.ts) the canvas draws connectors for; without one, the camera's. */
  zoom?: ConnectorZoom;
}) {
  const view = useViewApi();
  // Only the zoom's steps re-render this: under 15% (straight) and each step of the headers' scale.
  const cameraStraight = useView((s) => !settled && s.camera.zoom < STRAIGHT_BELOW_ZOOM);
  const cameraStep = useView((s) => (settled ? 1 : stepOf(s.camera.zoom)));
  const settledStraight = useSyncExternalStore(settled?.subscribe ?? noSubscribe, () => (settled ? settled.get() < STRAIGHT_BELOW_ZOOM : false));
  const settledStep = useSyncExternalStore(settled?.subscribe ?? noSubscribe, () => (settled ? stepOf(settled.get()) : 1));
  const straightLines = settled ? settledStraight : cameraStraight;
  // The headers' height in canvas px, rounded up to a whole step of their scale: a re-route only when the zoom crosses
  // 100%, 50%, 33% or 25%, and never a route through a header that grew.
  const headerStep = settled ? settledStep : cameraStep;
  const selected = useView((s) => s.selected);
  const hoveredFrame = useView((s) => s.hoveredFrame);
  const showAll = useView((s) => s.allConnectors);
  const dragging = useView((s) => s.dragging);
  const selectedConnector = useView((s) => s.selectedConnector);
  const hidden = useView((s) => s.hiddenConnectors);
  const [hoveredConnector, setHoveredConnector] = useState<string | null>(null);
  // A dragged frame where it is now; once the document has it there too, the drag position is let go.
  const placed = useMemo(
    () => (dragging ? frames.map((f) => (f.id === dragging.id ? { ...f, x: dragging.x, y: dragging.y } : f)) : frames),
    [frames, dragging],
  );
  useEffect(() => {
    if (!dragging) return;
    const f = frames.find((fr) => fr.id === dragging.id);
    if (f && f.x === dragging.x && f.y === dragging.y) view.getState().setDragging(null);
  }, [frames, dragging, view]);
  // Routing every connector is the costly part (a canvas of 40 screens has 1560 found links): each header step's
  // routes are kept while the frames and arrows stay, so zooming back across a step does not route them all again.
  const routed = useMemo(() => new Map<number, ConnectorLayout[]>(), [placed, arrows, straightLines]);
  const all = useMemo(() => {
    const step = straightLines ? 0 : headerStep;
    let hit = routed.get(step);
    if (!hit) {
      hit = layoutConnectors(placed, arrows, straightLines, HEADER_ROOM * headerStep);
      routed.set(step, hit);
    }
    return hit;
  }, [routed, placed, arrows, straightLines, headerStep]);
  const layouts = useMemo(() => (hidden.length ? all.filter((c) => !hidden.includes(c.id)) : all), [all, hidden]);
  // The hovered connector is drawn last: on top, so a press where it is hovered reaches it, not a bundled neighbour.
  const drawn = useMemo(() => {
    const at = hoveredConnector ? layouts.findIndex((c) => c.id === hoveredConnector) : -1;
    return at < 0 ? layouts : [...layouts.slice(0, at), ...layouts.slice(at + 1), layouts[at] as ConnectorLayout];
  }, [layouts, hoveredConnector]);
  // Each connector's arrowhead marker id: its place in the layout, so the hovered one drawn last keeps its own.
  const headIds = useMemo(() => new Map(layouts.map((c, i) => [c.id, i])), [layouts]);
  // The hit strokes' handlers, the same for every connector and every render, so a hover or a selection re-renders
  // only the connectors whose strength or selection it changes (ConnectorPath is memoised), not all of them.
  const hover = useMemo<ConnectorHover>(() => {
    /** The connector the pointer is nearest, from a pointer event over any hit stroke (canvas px from the SVG's CTM). */
    const nearest = (e: React.PointerEvent<SVGPathElement>, fallback: string) => {
      const m = e.currentTarget.ownerSVGElement?.getScreenCTM?.();
      if (!m || typeof DOMPoint !== "function") return fallback;
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
      return nearestConnector(layouts, { x: p.x, y: p.y }) ?? fallback;
    };
    return {
      enter: (e, id) => setHoveredConnector(nearest(e, id)),
      move: (e, id) => {
        const near = nearest(e, id);
        setHoveredConnector((h) => (h === near ? h : near));
      },
      leave: (e) => {
        // Onto another connector's hit stroke: its own enter says which is nearest. Off them all: none.
        if ((e.relatedTarget as Element | null)?.closest?.("[data-connector]")) return;
        setHoveredConnector(null);
      },
    };
  }, [layouts]);
  const hovered = hoveredConnector && !straightLines ? layouts.find((c) => c.id === hoveredConnector) : undefined;
  const found = useElementLead(hovered, placed);
  // Off by default (⇧C, the canvas menu): no arrows on the frames until asked. Once on, the selected or hovered frame's are strong.
  if (!showAll || !layouts.length) return null;
  const ctx = { selectedFrame: selected, hoveredFrame, showAll: false, zoom: straightLines ? 0 : 1, hoveredConnector };
  const picked = selectedConnector ? layouts.find((c) => c.id === selectedConnector) : undefined;
  const leadFrame = hovered && found?.id === hovered.id ? placed.find((f) => f.id === hovered.from) : undefined;
  const leadBox = leadFrame && found ? elementOnCanvas(leadFrame, found.box) : null;
  const lead = hovered && leadBox && hovered.points[0] ? leadOf(hovered.points[0], leadBox) : null;
  return (
    <>
      <svg className="ed-conn" aria-hidden="true" data-testid="editor-connectors" data-all={showAll ? "" : undefined}>
        {drawn.map((c) => {
          const isSel = c.id === selectedConnector;
          // Strength needs only from, to and kind; an arrow without a kind is a flow step, as strong as a link.
          const strength = isSel || c.id === hoveredConnector ? 1 : strengthOf({ ...c, kind: c.kind ?? "link" }, ctx);
          return (
            <ConnectorPath
              key={c.id}
              c={c}
              strength={strength}
              selected={isSel}
              dot={!straightLines}
              head={`ed-conn-head-${headIds.get(c.id)}`}
              hover={hover}
            />
          );
        })}
        {lead && leadBox && (
          <g className="ed-conn-lead" data-testid="editor-connector-lead" data-connector-lead={hovered?.id}>
            <path className="ed-conn-lead-line" d={`M${lead.from.x} ${lead.from.y} L${lead.to.x} ${lead.to.y}`} />
            <rect className="ed-conn-lead-box" data-testid="editor-connector-lead-box" x={leadBox.x} y={leadBox.y} width={leadBox.w} height={leadBox.h} />
          </g>
        )}
      </svg>
      {!straightLines &&
        layouts.map((c) =>
          c.kind && (labelShown(c, ctx) || c.id === selectedConnector) ? (
            <span
              key={c.id}
              className="ed-conn-label"
              data-testid="editor-connector-label"
              data-selected={c.id === selectedConnector ? "" : undefined}
              style={{ left: c.label.x, top: c.label.y }}
            >
              {labelText({ text: c.text, kind: c.kind })}
            </span>
          ) : null,
        )}
      {picked && !straightLines && (
        <ConnectorPopover
          c={picked}
          frames={frames}
          onHide={() => view.getState().hideConnector(picked.id)}
          onPlay={() => view.getState().play({ flow: FROM_PREFIX + picked.from, at: 0 })}
        />
      )}
    </>
  );
});

interface ConnectorHover {
  enter: (e: React.PointerEvent<SVGPathElement>, id: string) => void;
  move: (e: React.PointerEvent<SVGPathElement>, id: string) => void;
  leave: (e: React.PointerEvent<SVGPathElement>) => void;
}

/**
 * One connector: its line, source dot, arrowhead and hit stroke. The strength is --ed-s, read as the stroke and fill
 * opacity of the line, dot and head (editor.css), not an `opacity` on the group: each such group would be a composited
 * layer of its own over the live frames. Renders only when its route, strength or selection changes.
 */
const ConnectorPath = memo(function ConnectorPath({
  c,
  strength,
  selected,
  dot,
  head,
  hover,
}: {
  c: ConnectorLayout;
  strength: number;
  selected: boolean;
  dot: boolean;
  head: string;
  hover: ConnectorHover;
}) {
  const start = c.points[0];
  return (
    <g className="ed-conn-c" data-kind={c.kind ?? undefined} data-selected={selected ? "" : undefined} style={{ ["--ed-s" as string]: strength }}>
      {/* Its own arrowhead, in units of the stroke width so it keeps its size on screen at any zoom, inside the group
          so it takes the group's strength and, when selected, its blue (a marker inherits from where it is, not from
          the line that uses it). */}
      <marker id={head} viewBox="0 0 6 8" refX="6" refY="4" markerWidth="4" markerHeight="5.33" orient="auto" markerUnits="strokeWidth">
        <path className="ed-conn-head" d="M0 0 L6 4 L0 8 Z" />
      </marker>
      <path className="ed-conn-line" d={c.d} markerEnd={`url(#${head})`} data-testid="editor-flow" data-from={c.from} data-to={c.to} data-strength={strength} />
      {start && dot && <circle className="ed-conn-dot" cx={start.x} cy={start.y} />}
      {/* A wider, invisible stroke to hover and press: the line itself is 1.5 px. */}
      <path
        className="ed-conn-hit"
        d={c.d}
        data-connector={c.id}
        data-testid="editor-connector-hit"
        onPointerEnter={(e) => hover.enter(e, c.id)}
        onPointerMove={(e) => hover.move(e, c.id)}
        onPointerLeave={hover.leave}
      />
    </g>
  );
});

/**
 * The hovered connector's element in its source frame (FR-12's hover lead), asked of the frame's overlay: its visible
 * boxes, and its layers tree when the line alone can't say which element (lead.ts). Only a live frame can answer. A
 * frame showing its snapshot tile (15 to 40% zoom, SH-3) is a picture of its last load, so the element found there
 * while it was live is kept (`seenLeads`) and drawn on the picture. A draft or a frame without a page draws no lead. A
 * reply for a connector no longer hovered is dropped.
 */
function useElementLead(c: ConnectorLayout | undefined, frames: readonly Frame[]): { id: string; box: MarkBox } | null {
  const [found, setFound] = useState<{ id: string; box: MarkBox } | null>(null);
  const id = c?.id;
  const from = c?.from;
  const file = c?.source?.file;
  const line = c?.source?.line;
  const text = c?.text;
  const frameSrc = frames.find((f) => f.id === from && !f.draft)?.src;
  useEffect(() => {
    if (!id || !from || !file || !line || !frameSrc) return;
    const origin = frameOrigin(frameSrc, location.href);
    if (!origin) return;
    const key = `${from}|${frameSrc}|${id}`;
    if (!iframeOf(from)?.contentWindow) {
      const seen = seenLeads.get(key);
      if (seen) setFound({ id, box: seen });
      return;
    }
    const bridge = createBridge(window, () => iframeOf(from)?.contentWindow, origin);
    let live = true;
    const source = { file, line };
    void (async () => {
      const m = await bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes", 1500);
      if (!live || !m) return;
      let box = elementBoxFor(m.boxes, source);
      if (!box && text) {
        // The line is shared (a nav list's items) or is not an element's: the tree says which element has the text.
        const tree = await new Promise<TreeMessage | null>((done) => {
          const timer = setTimeout(() => (off(), done(null)), 1500);
          const off = bridge.onMessage((msg) => {
            if (msg.type !== "inspa:tree") return;
            clearTimeout(timer);
            off();
            done(msg);
          });
          if (!bridge.post({ type: "inspa:get-tree", version: PROTOCOL_VERSION })) {
            clearTimeout(timer);
            off();
            done(null);
          }
        });
        if (!live || !tree) return;
        box = elementBoxFor(m.boxes, source, text, tree.nodes);
      }
      if (!live || !box) return;
      if (seenLeads.size >= MAX_SEEN_LEADS) seenLeads.clear();
      seenLeads.set(key, box);
      setFound({ id, box });
    })();
    return () => {
      live = false;
      bridge.close();
    };
  }, [id, from, file, line, text, frameSrc]);
  return found;
}

/** The element each connector's lead last found in its live source frame, by frame, page and connector. */
const seenLeads = new Map<string, MarkBox>();
const MAX_SEEN_LEADS = 500;

const noSubscribe = () => () => undefined;
/** The step of the headers' scale at `zoom`: 1 from 100%, 2 from 50%, 3 from 33%... */
const stepOf = (zoom: number) => Math.ceil(chromeScale(zoom) - 1e-6);

const KIND_NAME = { link: "Link", redirect: "Redirect", opens: "Opens", seen: "Seen" } as const;

/**
 * The selected connector's popover (E05 › Select): From (the element, or the frame, then its file and line), To (the
 * route), Found, and Hide. Play from here walks the arrows on from the connector's source screen (Present). Go to source
 * opens the link's file and line in the editor app (`openSource`); a seen link has no line, and a host without
 * `openSource` keeps the button in place, aria-disabled, saying why.
 */
function ConnectorPopover({ c, frames, onHide, onPlay }: { c: ConnectorLayout; frames: readonly Frame[]; onHide: () => void; onPlay: () => void }) {
  const { openSource } = useCommands();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    delete node.dataset.flip;
    const r = node.getBoundingClientRect();
    const comp = node.ownerDocument.querySelector<HTMLElement>('[data-testid="composer"]')?.getBoundingClientRect();
    const bottomLimit = comp ? Math.min(window.innerHeight - 12, comp.top - 12) : window.innerHeight - 12;
    if (r.bottom > bottomLimit && r.top - r.height - 36 >= 64) node.dataset.flip = "above";
  }, [c.id, c.label.x, c.label.y]);
  const from = frames.find((f) => f.id === c.from);
  const to = frames.find((f) => f.id === c.to);
  const found = !c.kind ? "A step of a flow" : c.kind === "seen" ? "Seen in Interact mode" : "In the code";
  const at = c.source ? sourceLabel(c.source) : null;
  const go = c.source && openSource ? `${c.source.file}:${c.source.line}` : null;
  const why = !c.source ? "Seen in Interact mode: there is no line in the code to open" : "Opening the code isn't wired in this editor yet";
  return (
    <div
      ref={ref}
      className="ed-conn-pop"
      role="dialog"
      aria-label="Connector"
      data-testid="editor-connector-popover"
      style={{ left: c.label.x, top: c.label.y }}
    >
      <div className="ed-conn-pop-h">
        <b>Connector</b>
        <span className="ed-conn-pop-kind">{c.kind ? KIND_NAME[c.kind] : "Flow"}</span>
      </div>
      <dl className="ed-conn-pop-spec">
        <dt>From</dt>
        <dd>
          {c.text ? `${c.text} · ${from?.name ?? c.from}` : (from?.name ?? c.from)}
          {at && (
            <span className="ed-conn-pop-code ed-conn-pop-at" data-testid="editor-connector-at">
              {at}
            </span>
          )}
        </dd>
        <dt>To</dt>
        <dd className="ed-conn-pop-code">{to?.route || to?.name || c.to}</dd>
        <dt>Found</dt>
        <dd>{found}</dd>
      </dl>
      <div className="ed-conn-pop-actions">
        <button
          type="button"
          className="ed-conn-pop-btn"
          data-testid="editor-connector-go"
          aria-disabled={go ? undefined : true}
          title={go && at ? `Open ${at} in your editor` : why}
          onClick={go ? () => openSource?.(go) : undefined}
        >
          Go to source
        </button>
        <button type="button" className="ed-conn-pop-btn" data-testid="editor-connector-play" title="Walk the flow from this screen" onClick={onPlay}>
          Play from here
        </button>
        <button
          type="button"
          className="ed-conn-pop-btn ed-conn-pop-btn--ghost"
          data-testid="editor-connector-hide"
          title="Links found in the code can't be deleted from the canvas, only hidden. Show hidden connectors brings them back."
          onClick={onHide}
        >
          Hide
        </button>
      </div>
    </div>
  );
}
