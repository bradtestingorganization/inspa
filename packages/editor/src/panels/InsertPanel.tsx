/** The components as tiles to put on a page, beside the pages (libraryInsert.tsx). Closing it brings back what it covered. */
import { useEffect, useState } from "react";
import "./library.css";
import { useCommands, useViewApi } from "../stores.js";
import { useLibrary, useLibraryApi } from "../system/libraryView.js";
import { InsertView } from "./libraryInsert.js";
import { panelLink } from "./panelLink.js";
import { PanelError, PanelSearch, PanelState, Skeleton } from "./PanelParts.js";

export function InsertPanel() {
  const api = useLibraryApi();
  const view = useViewApi();
  const { library } = useCommands();
  const data = useLibrary((s) => s.data);
  const error = useLibrary((s) => s.error);
  const [query, setQuery] = useState("");
  // Left without a place picked: the library is where it was. In a narrow window the right panel only folds this one.
  useEffect(
    () => () => {
      const { at } = api.getState();
      if (at.at === "insert" && panelLink(view)?.getState().folded !== "insert")
        api.setState({ at: at.id ? { at: "component", id: at.id } : { at: "everything" } });
    },
    [api, view],
  );
  if (!library) return <PanelState title="The library isn't available here" testid="library-none" />;
  if (error && !data) return <PanelError title="Couldn't read your library" message={error} onRetry={() => api.setState({ error: null })} />;
  return (
    <>
      <header className="v-ph">
        <h2 className="ed-ph-t">
          <b>Put on a page</b>
        </h2>
        <button
          type="button"
          className="v-ib"
          aria-label="Close"
          title="Close"
          data-testid="library-insert-close"
          onClick={() => panelLink(view)?.getState().back()}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>
      <PanelSearch value={query} onChange={setQuery} label="Find a component" testid="library-search" />
      {data ? <InsertView query={query} /> : <Skeleton label="Your components" thumb={false} />}
    </>
  );
}
