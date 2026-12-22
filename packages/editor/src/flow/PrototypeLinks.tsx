/**
 * The prototypes' links on the canvas: from the element that takes you on (outlined) to the screen it opens, with a pill
 * that says how. A press on the pill opens the link in the right panel. Routed like the app's own links (connectors.ts).
 */
import type { PrototypeLink } from "@inspa/protocol";
import { useMemo, useState, useEffect } from "react";
import { chromeScale, HEADER_ROOM, type Frame } from "../doc.js";
import { linkBoxes, linkWord, prototypes, stepFrameId, usePrototypes, type Prototype } from "../drafts/prototypes.js";
import { usePageBoxes, type PageBoxes } from "../drafts/pageBoxes.js";
import { iframeOf } from "../layers/frameTree.js";
import { useDoc, useView } from "../stores.js";
import { layoutConnectors, type ConnectorInput } from "./connectors.js";
import { elementOnCanvas } from "./lead.js";

export function PrototypeLinks() {
  const list = usePrototypes((s) => s.list);
  const frames = useDoc((s) => s.frames);
  return (
    <>{list.map((p) => (frames.some((f) => f.id === stepFrameId(p.slug, p.doc.steps[0]!.id)) ? <Links key={p.slug} proto={p} frames={frames} /> : null))}</>
  );
}

function Links({ proto, frames: all }: { proto: Prototype; frames: readonly Frame[] }) {
  const { slug, doc } = proto;
  const dragging = useView((s) => s.dragging);
  // The headers keep their size on screen: a route is worked out again only when they grow by a whole step.
  const step = useView((s) => Math.ceil(chromeScale(s.camera.zoom) - 1e-6));
  const picked = usePrototypes((s) => (s.link?.slug === slug ? s.link.at : null));
  const [pages, setPages] = useState<Readonly<Record<string, PageBoxes>>>({});
  const mine = useMemo(
    () =>
      doc.steps.flatMap((s) => {
        const f = all.find((x) => x.id === stepFrameId(slug, s.id));
        return f ? [dragging?.id === f.id ? { ...f, x: dragging.x, y: dragging.y } : f] : [];
      }),
    [all, doc, slug, dragging],
  );
  const drawn = useMemo(() => {
    const links = doc.links.flatMap((l, at) => {
      const from = mine.find((f) => f.id === stepFrameId(slug, l.from));
      const to = mine.find((f) => f.id === stepFrameId(slug, l.to));
      if (!from || !to || from === to) return [];
      const page = pages[l.from];
      const box = page && linkBoxes(l, page.boxes, page.tree)[0];
      const el = box ? elementOnCanvas(from, box) : null;
      return [{ l, at, from, to, el }];
    });
    const arrows: ConnectorInput[] = links.map((x) => ({
      from: x.from.id,
      to: x.to.id,
      kind: "link",
      // The layout tells links apart by their words.
      text: String(x.at),
      ...(x.el ? { at: { x: x.el.x - x.from.x, y: x.el.y - x.from.y, w: x.el.w, h: x.el.h } } : {}),
    }));
    const routes = layoutConnectors(mine, arrows, false, HEADER_ROOM * step);
    return links.map((x, i) => ({ ...x, c: routes[i]! }));
  }, [doc, mine, pages, slug, step]);

  return (
    <>
      {mine.map((f) => {
        const s = doc.steps.find((x) => stepFrameId(slug, x.id) === f.id)!;
        return doc.links.some((l) => l.from === s.id && l.src) ? (
          <Watch key={f.id} frame={f} onPage={(page) => setPages((now) => ({ ...now, [s.id]: page }))} />
        ) : null;
      })}
      <svg className="ed-conn pt-links" aria-hidden="true" data-testid="prototype-links">
        {drawn.map(({ at, el, c }) => {
          const dot = c.points[0]!;
          const lead = el ? `M${Math.min(el.x + el.w, Math.max(el.x, dot.x))} ${Math.min(el.y + el.h, Math.max(el.y, dot.y))} L${dot.x} ${dot.y} ` : "";
          return (
            <g key={at} data-picked={picked === at ? "" : undefined}>
              <marker id={`pt-head-${slug}-${at}`} viewBox="0 0 8 12" refX="7" refY="6" markerWidth="5" markerHeight="7" orient="auto">
                <path className="pt-link-head" d="M1 1 L7 6 L1 11" />
              </marker>
              <path className="pt-link" d={lead + c.d} markerEnd={`url(#pt-head-${slug}-${at})`} data-testid="prototype-link-line" />
              {el && <rect className="pt-link-el" x={el.x} y={el.y} width={el.w} height={el.h} data-testid="prototype-link-element" />}
            </g>
          );
        })}
      </svg>
      {drawn.map(({ l, at, from, to, c }) => (
        <Pill
          key={at}
          link={l}
          name={`${linkWord(l)}: from ${from.name} to ${to.name}`}
          on={picked === at}
          x={c.label.x}
          y={c.label.y}
          onPick={() => prototypes.setState({ link: { slug, at } })}
        />
      ))}
    </>
  );
}

function Pill({ link, name, on, x, y, onPick }: { link: PrototypeLink; name: string; on: boolean; x: number; y: number; onPick: () => void }) {
  return (
    <button
      type="button"
      className="pt-pill"
      aria-label={name}
      aria-pressed={on}
      data-testid="prototype-link-pill"
      style={{ left: x, top: y }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onPick}
    >
      {linkWord(link)}
    </button>
  );
}

/** What shows on a step's live page. A picture of it (zoomed far out) keeps what was found while it was live. */
function Watch({ frame, onPage }: { frame: Frame; onPage: (page: PageBoxes) => void }) {
  const page = usePageBoxes(frame.src, () => iframeOf(frame.id)?.contentWindow, frame.id, 2000);
  useEffect(() => {
    if (page.boxes.length) onPage(page);
  }, [page]);
  return null;
}
