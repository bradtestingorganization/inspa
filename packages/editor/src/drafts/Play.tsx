/**
 * Play: click through a prototype in the whole window. The pages and screens run for real; over each part a link starts
 * from lies a clear button that goes where the link says, so nothing in the app has to know about the prototype.
 */
import { PROTOCOL_VERSION, type PrototypeLink } from "@inspa/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDoc, useView } from "../stores.js";
import { usePageBoxes } from "./pageBoxes.js";
import { linkBoxes, linkHint, prototypes, rowOf, stepFrameId, usePrototypes, type Prototype } from "./prototypes.js";
import "./prototypes.css";

const EASE = { soft: "cubic-bezier(.22,1,.36,1)", quick: "cubic-bezier(.2,0,0,1)", even: "linear" } as const;
const FROM = { fade: {}, rise: { transform: "translateY(24px)" }, slide: { transform: "translateX(48px)" } } as const;

/** A screen's page: about the row it was opened from, and coming in as its link says. */
export function stepUrl(src: string, link: PrototypeLink | null, row: Record<string, string> = {}): string {
  const u = new URL(src);
  if (Object.keys(row).length) u.searchParams.set("row", JSON.stringify(row));
  if (!link || link.motion === "none") return u.href;
  u.searchParams.set("motion", link.motion);
  u.searchParams.set("ms", String(link.ms));
  u.searchParams.set("feel", link.feel);
  return u.href;
}

export function Play() {
  const proto = usePrototypes((s) => s.list.find((p) => p.slug === s.playing));
  // Added, undone or thrown away while it plays: it closes.
  const gone = usePrototypes((s) => s.playing !== null && !s.list.some((p) => p.slug === s.playing));
  useEffect(() => {
    if (gone) prototypes.setState({ playing: null });
  }, [gone]);
  return proto ? <Player key={proto.slug} proto={proto} /> : null;
}

interface Visit {
  at: number;
  link: PrototypeLink | null;
  /** What the row it was opened from says; the steps after it are about that row too. */
  row: Record<string, string>;
}

function Player({ proto: { slug, doc } }: { proto: Prototype }) {
  const frames = useDoc((s) => s.frames);
  const reduced = useView((s) => s.reducedMotion);
  const [visits, setVisits] = useState<readonly Visit[]>([{ at: 0, link: null, row: {} }]);
  const [news, setNews] = useState(false);
  const page = useRef<HTMLIFrameElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const close = () => prototypes.setState({ playing: null });

  const { at, link, row } = visits.at(-1)!;
  const step = doc.steps[at] ?? doc.steps[0]!;
  const links = doc.links.filter((l) => l.from === step.id);
  const src = frames.find((f) => f.id === stepFrameId(slug, step.id))?.src ?? null;
  const url = src && step.screen ? stepUrl(src, reduced ? null : link, row) : src;
  const visit = `${visits.length} ${step.id}`;

  const go = useCallback(
    (l: PrototypeLink, from?: Record<string, string>) => {
      const to = doc.steps.findIndex((s) => s.id === l.to);
      if (to >= 0) setVisits((v) => [...v, { at: to, link: l, row: { ...v.at(-1)!.row, ...from } }]);
      root.current?.focus();
    },
    [doc],
  );
  const next = links[0] ?? null;
  const forward = () => (next ? go(next, rowFrom(next)) : at + 1 < doc.steps.length && setVisits((v) => [...v, { at: at + 1, link: null, row }]));
  const back = () => setVisits((v) => (v.length > 1 ? v.slice(0, -1) : v));
  const canGo = !!next || at + 1 < doc.steps.length;

  const onKey = (key: string): boolean => {
    const l = links.find((x) => x.when === "key" && x.key === key);
    if (l) go(l, rowFrom(l));
    else if (key === "Escape") close();
    else if (key === "ArrowRight") forward();
    else if (key === "ArrowLeft") back();
    else return false;
    return true;
  };
  const key = useRef(onKey);
  key.current = onKey;

  const shown = usePageBoxes(
    url,
    () => page.current?.contentWindow,
    visit,
    400,
    (bridge, type, m) => {
      // The app runs as it is: no outlines, and the arrows and Esc come here.
      if (type === "inspa:ready") bridge.post({ type: "inspa:present", version: PROTOCOL_VERSION, on: true });
      if (type === "inspa:key") key.current((m as { key: string }).key);
    },
  );

  const rowFrom = (l: PrototypeLink, b = linkBoxes(l, shown.boxes, shown.tree)[0]) => rowOf(b, shown.tree);

  useEffect(() => root.current?.focus(), []);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      // A focused button keeps its own keys.
      if (el.closest("button") && (e.key === "Enter" || e.key === " ")) return;
      if (key.current(e.key)) e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("keydown", down, true);
    return () => document.removeEventListener("keydown", down, true);
  }, []);
  // A page of the app can't say how it comes in: its frame does.
  useEffect(() => {
    const el = page.current;
    if (!el || step.screen || !link || link.motion === "none" || reduced || typeof el.animate !== "function") return;
    el.animate(
      [
        { opacity: 0, ...FROM[link.motion] },
        { opacity: 1, transform: "none" },
      ],
      { duration: link.ms, easing: EASE[link.feel] },
    );
  }, [visit]);

  const spots = links.flatMap((l, i) => (l.when === "key" ? [] : linkBoxes(l, shown.boxes, shown.tree).map((b, n) => ({ l, b, id: `${i}-${n}` }))));
  const lost = next?.src && next.when !== "key" && shown.boxes.length > 0 && !spots.length;
  const hint = !next
    ? canGo
      ? "Go on with the arrow"
      : "The last step"
    : lost
      ? `${next.text ?? "The part to click"} isn't showing. Go on with the arrow.`
      : linkHint(next);
  return (
    <div className="pt-play" ref={root} role="dialog" aria-modal="true" aria-label={`Play ${doc.title}`} tabIndex={-1} data-testid="prototype-player">
      <div className="pt-stage" data-new={news && step.screen ? "" : undefined}>
        {url ? (
          <iframe key={visit} ref={page} src={url} title={step.name} data-testid="prototype-player-page" />
        ) : (
          <p className="pt-play-none" role="status">
            {step.name} can't show while your app isn't running.
          </p>
        )}
        {spots.map(({ l, b, id }) => (
          <button
            key={id}
            type="button"
            className="pt-spot"
            data-new={news ? "" : undefined}
            aria-label={linkHint(l)}
            data-testid="prototype-spot"
            style={{ left: b.x, top: b.y, width: b.width, height: b.height }}
            onClick={() => go(l, rowFrom(l, b))}
            onPointerEnter={() => l.when === "hover" && go(l, rowFrom(l, b))}
          />
        ))}
        {news && spots[0] && (
          <span className="pt-note" style={{ left: spots[0].b.x, top: spots[0].b.y + spots[0].b.height + 10 }}>
            {hint}
          </span>
        )}
      </div>
      <div className="pt-bar" role="toolbar" aria-label="Play">
        <button type="button" className="ip-kit-btn" data-testid="prototype-player-close" onClick={close}>
          Close
        </button>
        <i aria-hidden="true" />
        <Arrow label="Back" d="M9.5 3.5L5 8l4.500 4.500" off={visits.length < 2} onClick={back} />
        <Arrow label="Next" d="M3 8h9.500M9 4l4 4-4 4" off={!canGo} onClick={forward} />
        <p role="status" data-testid="prototype-player-step">
          <b>
            {at + 1} of {doc.steps.length}, {step.name}
          </b>
          <span>{hint}</span>
        </p>
        <button type="button" className="ip-kit-btn" aria-pressed={news} data-testid="prototype-player-new" onClick={() => setNews(!news)}>
          <span className="pt-sq" aria-hidden="true" />
          {news ? "Hide what's new" : "Show what's new"}
        </button>
        <button type="button" className="ip-kit-btn" data-testid="prototype-player-restart" onClick={() => setVisits([{ at: 0, link: null, row: {} }])}>
          Restart
        </button>
        <button type="button" className="ip-kit-btn ip-kit-btn--primary" onClick={() => prototypes.setState({ playing: null, adding: slug })}>
          Add to app
        </button>
      </div>
    </div>
  );
}

function Arrow({ label, d, off, onClick }: { label: string; d: string; off: boolean; onClick: () => void }) {
  return (
    <button type="button" className="v-ib" aria-label={label} title={label} disabled={off} onClick={onClick}>
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={d} />
      </svg>
    </button>
  );
}
