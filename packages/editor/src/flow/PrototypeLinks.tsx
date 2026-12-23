/**
 * The prototypes' links on the canvas: from the element that takes you on (outlined) to the screen it opens, with a pill
 * that says how. A press on the pill opens the link in the right panel.
 */
import type { PrototypeLink } from "@inspa/protocol";
import { useMemo, useState, useEffect } from "react";
import type { Frame } from "../doc.js";
import { linkBoxes, linkWord, prototypes, stepFrameId, usePrototypes, type Prototype } from "../drafts/prototypes.js";
import { usePageBoxes, type PageBoxes } from "../drafts/pageBoxes.js";
import { iframeOf } from "../layers/frameTree.js";
import { useDoc, useView } from "../stores.js";
import { linkRoute } from "./linkRoute.js";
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
  // Zoomed out, a pill has no room between its pages.
  const far = useView((s) => s.camera.zoom < 0.42);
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
  const drawn = useMemo(
    () =>
      doc.links.flatMap((l, at) => {
        const from = mine.find((f) => f.id === stepFrameId(slug, l.from));
        const to = mine.find((f) => f.id === stepFrameId(slug, l.to));
        if (!from || !to || from === to) return [];
        const page = pages[l.from];
        const box = page && linkBoxes(l, page.boxes, page.tree)[0];
        const el = box ? elementOnCanvas(from, box) : null;
        return [{ l, at, from, to, el, c: linkRoute(from, to, el) }];
      }),
    [doc, mine, pages, slug],
  );

  return (
    <>
      {mine.map((f) => {
        const s = doc.steps.find((x) => stepFrameId(slug, x.id) === f.id)!;
        return doc.links.some((l) => l.from === s.id && l.src) ? (
          <Watch key={f.id} frame={f} onPage={(page) => setPages((now) => ({ ...now, [s.id]: page }))} />
        ) : null;
      })}
      <svg className="ed-conn pt-links" aria-hidden="true" data-testid="prototype-links">
        {drawn.map(({ at, el, c }) => (
          <g key={at} data-picked={picked === at ? "" : undefined}>
            <marker id={`pt-head-${slug}-${at}`} viewBox="0 0 8 12" refX="7" refY="6" markerWidth="5" markerHeight="7" orient="auto">
              <path className="pt-link-head" d="M1 1 L7 6 L1 11" />
            </marker>
            <path className="pt-link" d={c.d} markerEnd={`url(#pt-head-${slug}-${at})`} data-testid="prototype-link-line" />
            {el && <rect className="pt-link-el" x={el.x} y={el.y} width={el.w} height={el.h} data-testid="prototype-link-element" />}
          </g>
        ))}
      </svg>
      {(far ? [] : drawn).map(({ l, at, from, to, c }) => (
        <Pill
          key={at}
          link={l}
          name={`${linkWord(l)}: from ${from.name} to ${to.name}`}
          on={picked === at}
          x={c.x}
          y={c.y}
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
