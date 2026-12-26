/**
 * Components as live tiles. One that can't be drawn on its own is left out: every tile is first drawn out of sight and
 * takes its place once it shows something, so a list never fills with empty boxes. Also a library's own screen: its
 * parts in this project, and shadcn/ui's other parts with a button to add each.
 */
import { useEffect, useRef, useState } from "react";
import { PanelSearch } from "../panels/PanelParts.js";
import { useCommands } from "../stores.js";
import type { LibraryGroup, LibraryPart } from "./commands.js";
import { LibraryLogo } from "./LibraryLogo.js";
import { useLibrary, useLibraryApi } from "./libraryView.js";
import { usual, words } from "./model.js";
import { Previews, Tile } from "./Previews.js";

export function Diamond() {
  return (
    <svg className="ed-lib-dia" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M6 1 11 6 6 11 1 6z" />
    </svg>
  );
}

export const usesLine = (n: number) => `${n} ${n === 1 ? "use" : "uses"}`;

export function PartTiles({ parts }: { parts: readonly LibraryPart[] }) {
  const api = useLibraryApi();
  const { go } = api.getState();
  const drawn = useLibrary((s) => s.drawn);
  const preview = useLibrary((s) => s.data!.preview);
  // Without a page to draw them on nothing says which can be drawn, so all of them are listed.
  const shown = (p: LibraryPart) => !preview || drawn[p.id] === "drawn";
  const waiting = !!preview && parts.some((p) => !drawn[p.id]);
  return (
    <>
      <Previews
        className="ed-lc-parts"
        onDrawn={(id, status) => {
          if (api.getState().drawn[id] !== status) api.setState((s) => ({ drawn: { ...s.drawn, [id]: status } }));
        }}
      >
        {parts.map((p) => (
          <button
            key={p.id}
            type="button"
            className={shown(p) ? undefined : "ed-lc-away"}
            title={p.about ?? p.description}
            onClick={() => go({ at: "component", id: p.id })}
            data-testid={shown(p) ? "library-part" : undefined}
            data-name={p.name}
          >
            <Tile cell={{ key: p.id, id: p.id, props: usual(p), ...(shown(p) ? {} : { away: true }) }} />
            <span>
              <b>{words(p.name)}</b>
              <small>{p.uses ? usesLine(p.uses) : "Not used yet"}</small>
            </span>
          </button>
        ))}
      </Previews>
      {waiting && !parts.some(shown) && (
        <p className="ed-lc-none" role="status">
          Drawing your components…
        </p>
      )}
      {!waiting && !!parts.length && !parts.some(shown) && (
        <p className="ed-lc-none">These components only work inside your pages, so there is nothing to show here.</p>
      )}
    </>
  );
}

/** One library the project uses, as a place to look through it. */
export function LibraryScreen({ group }: { group: LibraryGroup }) {
  const all = useLibrary((s) => s.data!.parts);
  const parts = all.filter((p) => p.library === group.id);
  return (
    <div className="ed-stage-in" data-testid="library-group">
      <header className="ed-lc-top ed-lc-lib">
        <LibraryLogo id={group.id} size={22} />
        <h2>{group.name}</h2>
        <span>{parts.length ? "Click one to try it, change it or put it on a page" : "None of its components are in this project yet"}</span>
        <a className="ed-lib-btn" href={group.docs} target="_blank" rel="noreferrer">
          Its website
        </a>
      </header>
      {!!parts.length && (
        <section className="ed-lc" aria-label="In this project">
          <header>
            <h3>In this project</h3>
          </header>
          <PartTiles parts={parts} />
        </section>
      )}
      {!!group.missing.length && <Missing group={group} />}
    </div>
  );
}

/** shadcn/ui's parts that aren't in the project: each says what it is for, and Add copies it in. */
function Missing({ group }: { group: LibraryGroup }) {
  const { libraryEdits } = useCommands();
  const { go } = useLibraryApi().getState();
  const parts = useLibrary((s) => s.data!.parts);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; err?: boolean } | null>(null);
  const wanted = useRef<string | null>(null);
  // Added and read again: straight to it.
  useEffect(() => {
    const part = wanted.current && parts.find((p) => p.library === group.id && p.file.replace(/^.*\/|\.\w+$/g, "") === wanted.current);
    if (part) go({ at: "component", id: part.id });
  }, [parts, group.id, go]);
  const q = query.trim().toLowerCase();
  const list = group.missing.filter((m) => !q || words(m.name).toLowerCase().includes(q) || m.line.toLowerCase().includes(q));
  const add = (name: string) => {
    setAdding(name);
    setSaid(null);
    wanted.current = name;
    libraryEdits!.addParts([name]).then(
      () => setAdding(null),
      (e: unknown) => {
        wanted.current = null;
        setAdding(null);
        setSaid({ text: e instanceof Error ? e.message : String(e), err: true });
      },
    );
  };
  return (
    <section className="ed-lc" aria-label={`More from ${group.name}`} data-testid="library-missing">
      <header>
        <h3>More from {group.name}</h3>
        <span>Adding one copies it into your code. You can undo it.</span>
      </header>
      {group.missing.length > 9 && <PanelSearch value={query} onChange={setQuery} label={`Search ${group.name}`} testid="library-missing-search" />}
      {said && (
        <p className="ed-lib-err" role="alert">
          {said.text}
        </p>
      )}
      <ul className="ed-lc-more">
        {list.map((m) => (
          <li key={m.name}>
            <span>
              <b>{words(m.name)}</b>
              <small>{m.line}</small>
            </span>
            {libraryEdits && (
              <button
                type="button"
                className="ed-lib-btn ed-lib-btn--sm"
                disabled={!!adding}
                aria-label={`Add ${words(m.name)}`}
                onClick={() => add(m.name)}
                data-testid="library-add-part"
                data-name={m.name}
              >
                {adding === m.name ? "Adding…" : "Add"}
              </button>
            )}
          </li>
        ))}
      </ul>
      {!list.length && <p className="ed-lc-none">Nothing matches "{query.trim()}".</p>}
    </section>
  );
}
