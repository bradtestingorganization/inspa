/**
 * The Components tab (#210): the app's real components, found in its source.
 * Search, a list grouped by folder with usage counts, and a detail view with the
 * props table and every call site. Clicking a call site asks the canvas to select it.
 */
import { useEffect, useMemo, useState } from "react";
import {
  type CatalogComponent,
  type CatalogDetail,
  type ComponentView,
  componentId,
  filterComponents,
  groupByFolder,
  usesText,
} from "./components.js";

type Load<T> = { kind: "loading" } | { kind: "ok"; value: T } | { kind: "error"; message: string };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface ComponentsPanelProps {
  load: () => Promise<CatalogComponent[]>;
  loadDetail: (id: string) => Promise<CatalogDetail>;
  /** Select the element at this call site (`file:line:column`) in the canvas. */
  onSelectSite: (src: string) => void;
  /** Call site the canvas couldn't find on the current page (from `inspa:select-missing`). */
  missing?: string | null;
  /** Show this component on its own on the canvas (#211); called when a component is opened. */
  onView?: (view: ComponentView) => void;
  /** The component the canvas shows now, if any. */
  viewing?: ComponentView | null;
}

export function ComponentsPanel({ load, loadDetail, onSelectSite, missing, onView, viewing }: ComponentsPanelProps) {
  const [list, setList] = useState<Load<CatalogComponent[]>>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    load().then(
      (value) => live && setList({ kind: "ok", value }),
      (e: unknown) => live && setList({ kind: "error", message: errText(e) }),
    );
    return () => {
      live = false;
    };
  }, [load]);

  const all = list.kind === "ok" ? list.value : [];
  const groups = useMemo(() => groupByFolder(filterComponents(all, query)), [all, query]);

  if (open) {
    return (
      <ComponentDetailView
        id={open}
        loadDetail={loadDetail}
        onBack={() => setOpen(null)}
        onSelectSite={onSelectSite}
        missing={missing ?? null}
        {...(onView ? { onView } : {})}
        viewing={viewing ?? null}
      />
    );
  }

  return (
    <section className="ip-comps" aria-label="Components">
      <div className="ip-tokens-head">
        <strong>Components</strong>
        <span className="ip-tokens-sub">Found in your code · click for props and uses</span>
      </div>
      <input
        type="search"
        className="ip-comps-search"
        placeholder="Search components"
        aria-label="Search components"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {list.kind === "loading" && <p className="ip-tokens-note">Loading components…</p>}
      {list.kind === "error" && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          Couldn't load components: {list.message}
        </p>
      )}
      {list.kind === "ok" && all.length === 0 && (
        <p className="ip-tokens-note" data-testid="components-empty">
          No components found. Inspa lists exported PascalCase components from your <code>.tsx</code> files; shared
          ones come from <code>src/components</code> or the <code>"components"</code> folders in{" "}
          <code>inspa.config.json</code>.
        </p>
      )}
      {list.kind === "ok" && all.length > 0 && groups.length === 0 && (
        <p className="ip-tokens-note">No components match “{query}”.</p>
      )}
      {groups.map((g) => (
        <section key={g.folder} className="ip-tokens-group" data-testid="components-group">
          <h3 title={g.shared ? "Shared components folder" : undefined}>
            {g.folder} <span className="ip-tokens-count">{g.components.length}</span>
          </h3>
          <ul>
            {g.components.map((c) => (
              <li key={`${c.file}#${c.name}`}>
                <button
                  type="button"
                  className="ip-token ip-comp"
                  title={`${c.file}:${c.line}${c.description ? ` · ${c.description}` : ""}`}
                  onClick={() => setOpen(componentId(c, all))}
                >
                  <span className="ip-token-name">{c.name}</span>
                  <span className="ip-token-value">{usesText(c.uses)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

export function ComponentDetailView({
  id,
  loadDetail,
  onBack,
  onSelectSite,
  missing,
  onView,
  viewing,
}: {
  id: string;
  loadDetail: (id: string) => Promise<CatalogDetail>;
  onBack: () => void;
  onSelectSite: (src: string) => void;
  missing: string | null;
  onView?: (view: ComponentView) => void;
  viewing: ComponentView | null;
}) {
  const [state, setState] = useState<Load<CatalogDetail>>({ kind: "loading" });
  const [asked, setAsked] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    loadDetail(id).then(
      (value) => live && setState({ kind: "ok", value }),
      (e: unknown) => live && setState({ kind: "error", message: errText(e) }),
    );
    return () => {
      live = false;
    };
  }, [id, loadDetail]);

  const d = state.kind === "ok" ? state.value : null;
  // Opening a component shows it on its own on the canvas (#211).
  const view = d ? { name: d.name, file: d.file } : null;
  useEffect(() => {
    if (view && onView) onView(view);
    // Once per loaded component, not on every render.
  }, [view?.name, view?.file]);
  const shown = !!(viewing && view && viewing.name === view.name && viewing.file === view.file);
  return (
    <section className="ip-comps" aria-label="Component details">
      <button type="button" className="ip-link-btn" onClick={onBack}>
        ← All components
      </button>
      {state.kind === "loading" && <p className="ip-tokens-note">Loading…</p>}
      {state.kind === "error" && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          Couldn't load {id}: {state.message}
        </p>
      )}
      {d && (
        <>
          <h2 className="ip-comp-title">{`<${d.name}>`}</h2>
          <p className="ip-tokens-sub">
            <code>
              {d.file}:{d.line}
            </code>{" "}
            · {usesText(d.uses)}
          </p>
          {onView && (
            <p className="ip-tokens-note">
              {shown ? (
                <span data-testid="component-view-note">
                  On the canvas: each real variant of {`<${d.name}>`}. Click one to select it and prompt.
                </span>
              ) : (
                <button type="button" className="ip-link-btn" onClick={() => onView({ name: d.name, file: d.file })}>
                  View on canvas
                </button>
              )}
            </p>
          )}
          {d.description && <p className="ip-tokens-note">{d.description}</p>}

          <h3 className="ip-comp-h">Props</h3>
          {d.props.length === 0 ? (
            <p className="ip-tokens-note">No props declared in {d.file.split("/").pop()}.</p>
          ) : (
            <table className="ip-props" data-testid="props-table">
              <thead>
                <tr>
                  <th scope="col">Prop</th>
                  <th scope="col">Type</th>
                  <th scope="col">Default</th>
                </tr>
              </thead>
              <tbody>
                {d.props.map((p) => (
                  <tr key={p.name} title={p.description}>
                    <td>
                      <code>
                        {p.name}
                        {p.optional ? "?" : ""}
                      </code>
                    </td>
                    <td>
                      {p.values ? (
                        <span className="ip-prop-values">
                          {p.values.map((v) => (
                            <code key={v} className="ip-prop-value">
                              {v}
                            </code>
                          ))}
                        </span>
                      ) : p.inherited ? (
                        <span className="ip-muted">inherited</span>
                      ) : (
                        <code>{p.type || "—"}</code>
                      )}
                    </td>
                    <td>{p.default !== undefined ? <code>{p.default}</code> : <span className="ip-muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {d.extends.length > 0 && (
            <p className="ip-tokens-note">
              Also accepts the props of {d.extends.map((e, i) => <code key={i}>{(i ? ", " : "") + e}</code>)}.
            </p>
          )}

          <h3 className="ip-comp-h">
            Used in {d.callSites.length} place{d.callSites.length === 1 ? "" : "s"}
          </h3>
          {missing && asked === missing && (
            <p className="ip-tokens-note" role="status">
              That use isn't on this page. Navigate to it in the canvas, then click it again.
            </p>
          )}
          <ul className="ip-sites">
            {d.callSites.map((s) => (
              <li key={s.src}>
                <button
                  type="button"
                  className="ip-site"
                  title={`Select this ${d.name} in the canvas`}
                  onClick={() => {
                    setAsked(s.src);
                    onSelectSite(s.src);
                  }}
                >
                  <span className="ip-site-where">
                    {s.file.split("/").pop()}:{s.line}
                  </span>
                  <code className="ip-site-code">{s.text}</code>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
