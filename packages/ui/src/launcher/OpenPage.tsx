/** Open a page: find one page of a project and open it alone, or on the canvas with the others. */
import { Dialog } from "@inspa/editor/settings";
import { useEffect, useState } from "react";
import type { LauncherApi } from "./api.js";
import { SearchIcon } from "./Home.js";
import { ORIGINAL, readPages, type HomePage, type HomeProject, type Target } from "./projects.js";

export function OpenPage({ api, project, onOpen, onClose }: { api: LauncherApi; project: HomeProject; onOpen: (target: Target) => void; onClose: () => void }) {
  const [pages, setPages] = useState<HomePage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [active, setActive] = useState(0);
  const [design, setDesign] = useState(project.designs[0]?.slug ?? ORIGINAL);

  useEffect(() => {
    let live = true;
    readPages(api, project.path).then(
      (r) => live && setPages(r.pages),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [api, project.path]);

  const q = typed.trim();
  const found = (pages ?? []).filter((p) => `${p.label} ${p.path}`.toLowerCase().includes(q.toLowerCase()));
  // An address that is not in the list: one with a query, or a page of a list with its id filled in.
  const address = q.startsWith("/") && !found.some((p) => p.path === q) ? q : null;
  const rows = [...found.map((p) => p.path), ...(address ? [address] : [])];
  const chosen = rows[Math.min(active, rows.length - 1)];
  // `/invoices/:id` is a pattern, not an address: the canvas asks which one.
  const open = (alone: boolean, page = chosen) => page !== undefined && onOpen({ ...(project.noDesigns ? {} : { design }), page, ...(alone ? { alone } : {}) });
  const move = (by: number) => {
    const to = Math.max(0, Math.min(rows.length - 1, active + by));
    setActive(to);
    document.getElementById(`hm-page-${to}`)?.scrollIntoView?.({ block: "nearest" });
  };

  return (
    <Dialog label="Open a page" top={120} width={600} className="hm-find" testId="open-page" onClose={onClose}>
      <label className="hm-find-top">
        <SearchIcon />
        <input
          // The dialog is opened to type in it.
          autoFocus
          type="text"
          role="combobox"
          aria-label="Find a page"
          aria-expanded={rows.length > 0}
          aria-controls="hm-pages"
          aria-activedescendant={chosen === undefined ? undefined : `hm-page-${Math.min(active, rows.length - 1)}`}
          placeholder="Find a page"
          value={typed}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setTyped(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown") move(1);
            else if (e.key === "ArrowUp") move(-1);
            else if (e.key === "Enter") open(true);
            else return;
            e.preventDefault();
          }}
        />
        <kbd className="st-kbd">Esc</kbd>
      </label>
      <div className="hm-find-list">
        <p className="st-muted st-small">Pages in {project.name}</p>
        {error ? (
          <p className="st-bad" role="alert">
            {error}
          </p>
        ) : null}
        {pages && !found.length ? (
          <p role="status">{q ? "No page matches that." : "Inspa found no pages in this project's code. Type an address instead."}</p>
        ) : null}
        <div id="hm-pages" role="listbox" aria-label={`Pages in ${project.name}`} aria-busy={!pages && !error}>
          {rows.map((path, i) => (
            // Keyboard: the field above owns the list, as in any combobox.
            <div
              key={path}
              id={`hm-page-${i}`}
              role="option"
              aria-selected={path === chosen}
              className="hm-page"
              onMouseMove={() => i !== active && setActive(i)}
              onClick={() => setActive(i)}
              onDoubleClick={() => open(true, path)}
            >
              <b>{i < found.length ? found[i]!.label : "Open this address"}</b>
              <span className="st-mono st-muted">{path}</span>
              <span className="grow" />
              {path === chosen ? <span aria-hidden="true">↵</span> : null}
            </div>
          ))}
        </div>
        <p className="st-muted st-small">
          Not a page you can see here? Type its address, like <span className="st-mono">/invoices?status=paid</span>
        </p>
      </div>
      <div className="st-line hm-find-foot">
        {project.noDesigns ? null : (
          <label className="st-line">
            <b>In</b>
            <select className="st-in" value={design} onChange={(e) => setDesign(e.target.value)}>
              {project.designs.map((d) => (
                <option key={d.slug} value={d.slug}>
                  {d.name}
                </option>
              ))}
              <option value={ORIGINAL}>{project.direct ? "Main" : "Original app"}</option>
            </select>
          </label>
        )}
        <span className="grow" />
        <button type="button" className="st-btn" disabled={chosen === undefined} onClick={() => open(false)}>
          Open with all pages
        </button>
        <button type="button" className="st-btn st-btn--primary" disabled={chosen === undefined} onClick={() => open(true)}>
          Open just this page
        </button>
      </div>
    </Dialog>
  );
}
