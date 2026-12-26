/**
 * Assets: the library's components beside the pages of a design, to put on them. Drag one onto a page, or click it for
 * what it is, what it can look like and where it is used. The components themselves are changed in the library, which
 * opens in a tab of its own ("Go to main component"); what was changed there comes into this design from here.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./library.css";
import { External } from "../icons.js";
import { plural, why } from "../designs/model.js";
import { useCommands, useSession, useViewApi } from "../stores.js";
import { tip } from "../surfaces/tips.js";
import type { LibraryPart } from "../system/commands.js";
import { useDrawnParts, useLibrary, useLibraryApi, useLibraryData, type ChosenLook } from "../system/libraryView.js";
import { placesLine } from "../system/LibraryStage.js";
import { usual, words } from "../system/model.js";
import { PartFields } from "../system/PartFields.js";
import { Previews, Tile, type PreviewCell } from "../system/Previews.js";
import { Marked, PanelError, PanelSearch, PanelState, Skeleton } from "./PanelParts.js";
import { usePlacing, type Placing } from "./placing.js";

const NONE: readonly LibraryPart[] = [];
const NOTHING: ChosenLook = { props: {} };

const lookOf = (c: LibraryPart, chosen: ChosenLook | undefined): Pick<PreviewCell, "id" | "props" | "words"> => ({
  id: c.id,
  props: { ...usual(c), ...chosen?.props },
  ...(chosen?.words ? { words: chosen.words } : {}),
});

export function AssetsPanel() {
  const api = useLibraryApi();
  const { library, openLibrary } = useCommands();
  const data = useLibrary((s) => s.data);
  const error = useLibrary((s) => s.error);
  const open = useLibrary((s) => s.data?.parts.find((p) => p.id === s.asset));
  const [query, setQuery] = useState("");
  const ghost = useRef<HTMLDivElement>(null);
  const placing = usePlacing(ghost);
  useLibraryData(true);
  if (!library) return <PanelState title="The library isn't available here" testid="library-none" />;
  if (error && !data) return <PanelError title="Couldn't read your library" message={error} onRetry={() => api.setState({ error: null })} />;
  return (
    <>
      <header className="v-ph">
        <h2 className="ed-ph-t">
          <b>Assets</b>
        </h2>
        {openLibrary && (
          <button
            type="button"
            className="ed-lib-btn ed-lib-btn--sm"
            {...tip("Change components and styles, in a tab of its own")}
            data-testid="assets-library"
            onClick={() => openLibrary()}
          >
            Open library
            <External />
          </button>
        )}
      </header>
      <div className="ed-as">
        <div className="ed-as-all" inert={!!open}>
          <PanelSearch value={query} onChange={setQuery} label="Find a component" testid="assets-search" />
          <LibraryUpdate />
          {data ? <Tiles query={query} placing={placing} /> : <Skeleton label="Your components" thumb={false} />}
        </div>
        {open && <Details key={open.id} part={open} placing={placing} />}
      </div>
      <Said placing={placing} open={!!open} />
      <GhostPart ref={ghost} part={placing.inHand} />
    </>
  );
}

function Tiles({ query, placing }: { query: string; placing: Placing }) {
  const api = useLibraryApi();
  const onDrawn = useDrawnParts();
  const parts = useLibrary((s) => s.data?.parts ?? NONE);
  const groups = useLibrary((s) => s.data?.groups);
  const preview = useLibrary((s) => !!s.data?.preview);
  const drawn = useLibrary((s) => s.drawn);
  const chosen = useLibrary((s) => s.chosen);
  /** The parts that only make sense inside a page stay out; one nobody has drawn yet is drawn out of sight first. */
  const seen = (c: LibraryPart) => !preview || drawn[c.id] === "drawn";
  const q = query.trim().toLowerCase();
  const shown = parts.filter((c) => drawn[c.id] !== "alone" && (!q || c.name.toLowerCase().includes(q) || words(c.name).toLowerCase().includes(q)));
  const sections = [{ id: undefined, name: "" }, ...(groups ?? [])]
    .map((g) => ({ ...g, parts: shown.filter((p) => p.library === g.id) }))
    .filter((g) => g.parts.length);
  return (
    <div className="ed-lib-scroll" data-testid="assets-components">
      {!shown.length && <p className="ed-lib-hint">{q ? `No component matches "${query.trim()}".` : "This project has no components of its own yet."}</p>}
      <Previews className="ed-lib-tiles" onDrawn={onDrawn}>
        {sections.map((g) => [
          sections.length > 1 && g.parts.some(seen) && <h3 key={g.id ?? "own"}>{g.name || "Your own"}</h3>,
          ...g.parts.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`ed-lib-tile${seen(c) ? "" : " ed-lib-away"}`}
              data-can={placing.can ? "" : undefined}
              title={c.about ?? c.description}
              data-testid={seen(c) ? "library-card" : undefined}
              data-name={c.name}
              data-id={c.id}
              onPointerEnter={() => placing.ready(c)}
              onPointerDown={(e) => placing.press(c, e)}
              onClick={() => placing.dragged() || api.setState({ asset: c.id })}
            >
              <Tile cell={{ key: c.id, ...lookOf(c, chosen[c.id]), ...(seen(c) ? {} : { away: true }) }} />
              <b>
                <Marked text={words(c.name)} query={query} />
              </b>
            </button>
          )),
        ])}
      </Previews>
    </div>
  );
}

/** One component: how it looks as it is set here, and the ways on from it. */
function Details({ part, placing }: { part: LibraryPart; placing: Placing }) {
  const api = useLibraryApi();
  const { openLibrary } = useCommands();
  const chosen = useLibrary((s) => s.chosen[part.id] ?? NOTHING);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus({ preventScroll: true }), []);
  const choose = (next: Partial<ChosenLook>) => api.setState((s) => ({ chosen: { ...s.chosen, [part.id]: { ...(s.chosen[part.id] ?? NOTHING), ...next } } }));
  const leave = () => {
    api.setState({ asset: null });
    // Back on the tile it was opened from.
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`.ed-as-all [data-id="${CSS.escape(part.id)}"]`)?.focus());
  };
  return (
    <section
      className="ed-as-one"
      aria-label={words(part.name)}
      data-testid="assets-details"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        leave();
      }}
    >
      <button ref={back} type="button" className="ed-lib-back" onClick={leave} data-testid="assets-back">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M10 3.5 5.5 8l4.5 4.5" />
        </svg>
        All components
      </button>
      <div className="ed-as-scroll">
        <div
          className="ed-as-pic"
          data-can={placing.can ? "" : undefined}
          onPointerEnter={() => placing.ready(part)}
          onPointerDown={(e) => placing.press(part, e)}
        >
          <Previews>
            <Tile cell={{ key: part.id, ...lookOf(part, chosen) }} />
          </Previews>
        </div>
        <h3>{words(part.name)}</h3>
        {(part.about ?? part.description) && <p>{part.about ?? part.description}</p>}
        <p className="ed-as-uses">{part.uses ? `Used in ${placesLine(part)}` : "Not used yet"}</p>
        {part.note && (
          <ul className="ed-as-notes" aria-label="When to use it">
            {part.note
              .split("\n")
              .filter((l) => l.trim())
              .map((l, i) => (
                <li key={i}>{l}</li>
              ))}
          </ul>
        )}
        <PartFields part={part} chosen={chosen} choose={choose} />
      </div>
      <div className="ed-as-foot">
        {placing.can && (
          <button
            type="button"
            className="ed-lib-btn ed-lib-btn--ink"
            aria-pressed={placing.waiting?.id === part.id}
            onClick={(e) => placing.put(part, e)}
            data-testid="assets-put"
          >
            Put it on a page
          </button>
        )}
        {openLibrary && (
          <button type="button" className="ed-lib-btn" onClick={() => openLibrary(part.id)} data-testid="assets-main">
            Go to main component
          </button>
        )}
      </div>
    </section>
  );
}

/** What is going on with the component in hand. */
function Said({ placing, open }: { placing: Placing; open: boolean }) {
  const { walking, waiting, note } = placing;
  if (walking)
    return (
      <p className="ed-lib-note" role="status" data-testid="library-placing" data-slot={walking.at}>
        Placing {words(walking.part.name)} in {walking.place}. The arrows pick the place, Enter puts it there, Esc cancels.
      </p>
    );
  if (waiting)
    return (
      <p className="ed-lib-note" role="status" data-testid="library-placing">
        Click where {words(waiting.name)} goes on a page. Esc cancels.
      </p>
    );
  if (note)
    return (
      <p className={`ed-lib-note${note.err ? " ed-lib-note--err" : ""}`} role={note.err ? "alert" : "status"} data-testid="library-note">
        {note.text}
      </p>
    );
  return placing.can && !open ? <p className="ed-lib-hint">Drag one onto a page, or click it to see more.</p> : null;
}

/** The component in hand, alone and as big as on a page. It is there before it is needed, so it has something to show at once. */
function GhostPart({ part, ref }: { part: LibraryPart | null; ref: React.Ref<HTMLDivElement> }) {
  const size = useLibrary((s) => (part ? s.sizes[part.id] : undefined));
  const chosen = useLibrary((s) => (part ? s.chosen[part.id] : undefined));
  const onDrawn = useDrawnParts();
  return createPortal(
    <div ref={ref} className="ed-lg" aria-hidden="true" data-testid="library-ghost" style={{ width: size?.w ?? 160, height: size?.h ?? 44 }}>
      <div className="ed-lg-in">
        <Previews onDrawn={(id, status, s) => status === "drawn" && onDrawn(id, status, s)}>
          {part && <Tile cell={{ key: part.id, ...lookOf(part, chosen), bare: true }} alone={words(part.name)} waiting={words(part.name)} />}
        </Previews>
      </div>
    </div>,
    document.body,
  );
}

/** The library has changes this design was made without, or hasn't had since: they come in as one step, which Undo takes out. */
function LibraryUpdate() {
  const { designs } = useCommands();
  const view = useViewApi();
  const open = useSession((s) => s.designs?.open ?? null);
  const library = useSession((s) => s.designs?.library);
  const inDesign = useSession((s) => !!s.designs?.designs.some((d) => d.slug === s.designs?.open));
  const step = useSession((s) => `${s.steps.length}:${s.cur}`);
  const [steps, setSteps] = useState<readonly number[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const slug = library?.slug;
  const changes = library?.changes ?? 0;
  useEffect(() => {
    if (!designs || !slug || !open || !changes || open === slug) return setSteps([]);
    let live = true;
    designs.compare(slug, open).then(
      ({ pages }) => live && setSteps([...new Set(pages.flatMap((p) => p.differences.flatMap((d) => d.a?.steps ?? [])))].sort((a, b) => a - b)),
      () => undefined, // asked again after the next step
    );
    return () => {
      live = false;
    };
  }, [designs, slug, open, changes, step]);
  if (!steps.length) return null;
  const n = plural(steps.length, "change");
  if (!inDesign) return <p className="ed-as-new">{`The library has ${n} that ${steps.length === 1 ? "isn't" : "aren't"} in your app yet.`}</p>;
  const update = () => {
    setBusy(true);
    setProblem(null);
    designs!
      .copy({ from: slug!, to: open!, steps: [...steps], over: [] })
      .then(
        () => setSteps([]),
        (e: unknown) => setProblem(why(e, "The changes didn't go in.")),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="ed-as-new" data-testid="assets-update">
      <span role={problem ? "alert" : undefined}>{problem ?? `The library has ${n} this design doesn't have.`}</span>
      <button type="button" className="ed-lib-btn ed-lib-btn--sm" disabled={busy || view.getState().historyViewing !== null} onClick={update}>
        {busy ? "Updating…" : "Update"}
      </button>
    </div>
  );
}
