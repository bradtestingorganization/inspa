/**
 * The Library tab (#338): the repo's shared components as live renders inside the
 * running app's styles and providers. Open one to switch its variants (from its props)
 * and states (hover, focus, active, disabled, as on the canvas States row, #265), see
 * the tokens it uses with swatches (click one to jump to it), and find its instances
 * on the current page.
 *
 * Each render is the Vite plugin's single harness page in an iframe; it posts back
 * whether it rendered and which `var(--token)`s the rules styling it use.
 *
 * Add variant (#455): a union-typed prop offers **Add variant…**, one structured agent
 * edit of the component's files (see AddVariant.tsx); the new value then renders next to
 * the others.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { type AddVariantInput, AddVariantForm, type AddVariantOutcome, VariantStrip } from "./AddVariant.js";
import { COMPONENT_DRAG_TYPE } from "./CanvasComponentNode.js";
import { type CatalogComponent, type CatalogDetail, componentId, filterComponents, usesText } from "./components.js";
import {
  addableControls,
  controlValue,
  initialProps,
  type InsertSpec,
  insertSpec,
  LIBRARY_STATES,
  type LibraryProps,
  type LibraryRender,
  type LibraryState,
  libraryComponents,
  libraryUrl,
  parseRender,
  tokenRows,
  variantControls,
} from "./library.js";
import type { Token } from "./tokens.js";

type Load<T> = { kind: "loading" } | { kind: "ok"; value: T } | { kind: "error"; message: string };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface LibraryPanelProps {
  load: () => Promise<CatalogComponent[]>;
  loadDetail: (id: string) => Promise<CatalogDetail>;
  loadTokens: () => Promise<{ tokens: Token[] }>;
  /** The app's dev server URL (renders come from it); null before it is up. */
  appUrl: string | null;
  /** Open this component (Show in library); `n` changes on every request. */
  focus?: { name: string; file: string; n: number } | null;
  /** Jump to a token in the Tokens list. */
  onToken: (name: string) => void;
  /** Select every instance of these call sites on the canvas. */
  onFindInstances: (srcs: string[]) => void;
  /** A Find instances that matched nothing on this page (from `inspa:select-missing`). */
  missing?: string | null;
  /** Insert (#339): put this component in the app; the designer clicks the spot next. */
  onInsert?: (spec: InsertSpec) => void;
  /** The component being inserted right now (waiting for the click), if any. */
  inserting?: string | null;
  /** Add variant (#455): run the structured agent edit for component `id`; absent without an agent edit API. */
  onAddVariant?: (id: string, req: AddVariantInput) => Promise<AddVariantOutcome>;
  /**
   * Components on the canvas (#1377): put this component on the canvas home as a node (a live grid
   * of its variants). Says whether the node is new or was there already. Absent without a canvas home.
   */
  onAddToCanvas?: (c: CatalogDetail) => "added" | "exists";
}

export function LibraryPanel(props: LibraryPanelProps) {
  const { load, focus } = props;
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
  useEffect(() => {
    if (!focus || list.kind !== "ok") return;
    const c = all.find((x) => x.name === focus.name && x.file === focus.file) ?? all.find((x) => x.name === focus.name);
    if (c) setOpen(componentId(c, all));
  }, [focus?.n, list.kind]);

  const { shared, reused } = useMemo(() => libraryComponents(filterComponents(all, query)), [all, query]);

  if (open) return <LibraryDetail {...props} id={open} onBack={() => setOpen(null)} />;

  const section = (title: string, hint: string, items: CatalogComponent[]) =>
    items.length > 0 && (
      <section className="ip-tokens-group" data-testid="library-group">
        <h3 title={hint}>
          {title} <span className="ip-tokens-count">{items.length}</span>
        </h3>
        <ul className="ip-lib-grid">
          {items.map((c) => (
            <li key={`${c.file}#${c.name}`}>
              <button
                type="button"
                className="ip-lib-card"
                data-testid="library-item"
                aria-label={`${c.name}, ${usesText(c.uses)}`}
                title={`${c.file}:${c.line} · drag it into a blank draft on the canvas`}
                draggable
                onDragStart={(e) => {
                  // #236: the same drag the canvas's System list and + Component start (a blank draft takes it).
                  e.dataTransfer.setData(COMPONENT_DRAG_TYPE, JSON.stringify({ name: c.name, file: c.file }));
                  e.dataTransfer.setData("text/plain", c.name);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                onClick={() => setOpen(componentId(c, all))}
              >
                <Thumb appUrl={props.appUrl} component={c} />
                <span className="ip-lib-card-name">{c.name}</span>
                <span className="ip-lib-card-uses">{usesText(c.uses)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <section className="ip-comps" aria-label="Library">
      <div className="ip-tokens-head">
        <strong>Library</strong>
        <span className="ip-tokens-sub">Your components, live in your app's styles · click for variants, states and tokens</span>
      </div>
      <input
        type="search"
        className="ip-comps-search"
        placeholder="Search the library"
        aria-label="Search the library"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {list.kind === "loading" && <p className="ip-tokens-note">Loading components…</p>}
      {list.kind === "error" && (
        <p className="ip-tokens-note ip-tokens-note--error" role="alert">
          Couldn't load components: {list.message}
        </p>
      )}
      {list.kind === "ok" && shared.length + reused.length === 0 && (
        <p className="ip-tokens-note ip-empty-note" data-testid="library-empty">
          {query ? (
            <>No components match “{query}”.</>
          ) : (
            <>
              No shared components yet. The Library lists the components in <code>src/components</code> (or the{" "}
              <code>"components"</code> folders in <code>inspa.config.json</code>) and any component used in two or more
              places.
            </>
          )}
        </p>
      )}
      {section("Shared", "From your shared components folder", shared)}
      {section("Used in several places", "Components the app uses two or more times", reused)}
    </section>
  );
}

/** A small live render with the component's starting props (no call sites known yet: its own defaults). */
function Thumb({ appUrl, component }: { appUrl: string | null; component: CatalogComponent }) {
  const url = libraryUrl(appUrl, component, initialProps(component), null);
  if (!url) return <span className="ip-lib-thumb ip-lib-thumb--empty" aria-hidden="true" />;
  return (
    <iframe
      className="ip-lib-thumb"
      src={url}
      title={`${component.name} thumbnail`}
      loading="lazy"
      tabIndex={-1}
      aria-hidden="true"
      sandbox="allow-scripts allow-same-origin"
    />
  );
}

function LibraryDetail({
  id,
  onBack,
  loadDetail,
  loadTokens,
  appUrl,
  onToken,
  onFindInstances,
  missing,
  onInsert,
  inserting,
  onAddVariant,
  onAddToCanvas,
}: LibraryPanelProps & { id: string; onBack: () => void }) {
  /** Add to canvas (#1377): what happened, said once under the button. */
  const [onCanvas, setOnCanvas] = useState<"added" | "exists" | null>(null);
  const [state, setState] = useState<Load<CatalogDetail>>({ kind: "loading" });
  const [tokens, setTokens] = useState<Token[]>([]);
  const [props, setProps] = useState<LibraryProps>({});
  const [forced, setForced] = useState<LibraryState | null>(null);
  const [render, setRender] = useState<LibraryRender | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  /** Add variant (#455): the prop whose form is open, and the value just added (shown in the strip). */
  const [addFor, setAddFor] = useState<string | null>(null);
  const [added, setAdded] = useState<{ prop: string; value: string } | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    loadDetail(id).then(
      (value) => {
        if (!live) return;
        setState({ kind: "ok", value });
        setProps(initialProps(value, value.callSites));
        setForced(null);
        setAddFor(null);
        setAdded(null);
      },
      (e: unknown) => live && setState({ kind: "error", message: errText(e) }),
    );
    return () => {
      live = false;
    };
  }, [id, loadDetail]);

  useEffect(() => {
    let live = true;
    loadTokens().then(
      (r) => live && setTokens(r.tokens),
      () => undefined, // swatches are a nicety: names still show
    );
    return () => {
      live = false;
    };
  }, [loadTokens]);

  const d = state.kind === "ok" ? state.value : null;
  const url = d ? libraryUrl(appUrl, d, props, forced) : null;

  // The render reports back once per load.
  useEffect(() => {
    setRender(null);
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const r = parseRender(e.data);
      if (r) setRender(r);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [url]);

  const controls = useMemo(() => (d ? variantControls(d, d.callSites) : []), [d]);
  const addable = useMemo(() => new Set(addableControls(controls).map((c) => c.name)), [controls]);
  const addedControl = added ? controls.find((c) => c.name === added.prop && c.values.includes(added.value)) : undefined;
  const rows = useMemo(() => tokenRows(d?.tokens ?? [], render?.ok ? render.tokens : [], tokens), [d, render, tokens]);

  const setProp = (name: string, value: string | boolean) =>
    setProps((cur) => {
      const next = { ...cur };
      if (value === "" || value === false) delete next[name];
      else next[name] = value;
      return next;
    });

  return (
    <section className="ip-comps" aria-label="Library component">
      <button type="button" className="ip-link-btn" onClick={onBack}>
        ← Library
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
          {onInsert && (
            <div className="ip-lib-insert">
              <button
                type="button"
                className="ip-submit"
                aria-pressed={inserting === d.name}
                title="Then click a spot in your app: before, after or inside the element under the pointer"
                onClick={() => onInsert(insertSpec(d, props))}
              >
                Insert
              </button>
              <span className="ip-tokens-note">
                {inserting === d.name ? "Click a spot in your app (Esc cancels)." : "With the variant chosen below, then click a spot in your app."}
              </span>
            </div>
          )}

          {onAddToCanvas && (
            <div className="ip-lib-insert">
              <button type="button" className="ip-toggle" data-testid="library-add-to-canvas" title="Put this component on the canvas home as a live grid of its variants" onClick={() => setOnCanvas(onAddToCanvas(d))}>
                Add to canvas
              </button>
              <span className="ip-tokens-note" role="status">
                {onCanvas === "added"
                  ? `<${d.name}> is on the canvas now. Go back to the canvas to see its variants.`
                  : onCanvas === "exists"
                    ? `<${d.name}> is already on the canvas.`
                    : "As a live grid of its variants, next to your screens."}
              </span>
            </div>
          )}

          <div className="ip-lib-preview-box">
            {url ? (
              <iframe
                ref={frame}
                key={url}
                className="ip-lib-preview"
                data-testid="library-preview"
                src={url}
                title={`${d.name} preview`}
                sandbox="allow-scripts allow-same-origin"
              />
            ) : (
              <p className="ip-tokens-note">The preview appears once your app's dev server is up.</p>
            )}
          </div>
          {render && !render.ok && (
            <p className="ip-tokens-note" role="status" data-testid="library-needs-props">
              {`<${d.name}>`} needs props to render on its own{render.error ? ` (${render.error})` : ""}. Choose values
              below, or use <strong>Find instances</strong> to see it in your app.
            </p>
          )}

          <h3 className="ip-comp-h">Variants</h3>
          {controls.length === 0 ? (
            <p className="ip-tokens-note">No variant props (union types or booleans) declared on {`<${d.name}>`}.</p>
          ) : (
            <div className="ip-lib-controls">
              {controls.map((c) =>
                c.kind === "boolean" ? (
                  <label key={c.name} className="ip-lib-control">
                    <input
                      type="checkbox"
                      checked={controlValue(c, props) === true}
                      onChange={(e) => setProp(c.name, e.target.checked)}
                    />{" "}
                    <code>{c.name}</code>
                  </label>
                ) : (
                  <div key={c.name} className="ip-lib-control" role="group" aria-label={c.name}>
                    <code className="ip-lib-control-name">{c.name}</code>
                    <span className="ip-lib-choices">
                      {c.values.map((v) => (
                        <button
                          key={v}
                          type="button"
                          className="ip-toggle"
                          aria-pressed={controlValue(c, props) === v}
                          onClick={() => setProp(c.name, v)}
                          title={c.from === "uses" ? "A value this prop is given in your app" : undefined}
                        >
                          {v}
                        </button>
                      ))}
                      {onAddVariant && addable.has(c.name) && addFor !== c.name && (
                        <button
                          type="button"
                          className="ip-link-btn"
                          title={`Ask the agent for a new ${c.name} value in ${d.file}, shown here next to the others`}
                          onClick={() => setAddFor(c.name)}
                        >
                          Add variant…
                        </button>
                      )}
                    </span>
                    {onAddVariant && addFor === c.name && (
                      <AddVariantForm
                        component={d.name}
                        control={c}
                        onAdd={(req) => onAddVariant(id, req)}
                        onCancel={() => setAddFor(null)}
                        onDone={(detail, value) => {
                          setAddFor(null);
                          setAdded({ prop: c.name, value });
                          setState({ kind: "ok", value: detail });
                          setProps((cur) => ({ ...cur, [c.name]: value }));
                        }}
                      />
                    )}
                  </div>
                ),
              )}
            </div>
          )}
          {added && addedControl && (
            <>
              <p className="ip-tokens-note" role="status" data-testid="library-variant-added">
                Added {`${added.prop}="${added.value}"`} to {`<${d.name}>`}. Undo it from History like any step.
              </p>
              <VariantStrip appUrl={appUrl} detail={d} control={addedControl} props={props} added={added.value} />
            </>
          )}

          <h3 className="ip-comp-h">States</h3>
          <div className="ip-seg" role="group" aria-label="States">
            {LIBRARY_STATES.map((s) => (
              <button
                key={s.label}
                type="button"
                className="ip-toggle"
                aria-pressed={forced === s.id}
                onClick={() => setForced(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>

          <h3 className="ip-comp-h">Tokens it uses</h3>
          {rows.length === 0 ? (
            <p className="ip-tokens-note">No tokens (<code>var(--…)</code>) in {`<${d.name}>`}'s source or its stylesheets.</p>
          ) : (
            <ul className="ip-lib-tokens" data-testid="library-tokens">
              {rows.map((r) => (
                <li key={r.name}>
                  <button
                    type="button"
                    className="ip-token"
                    data-in-render={r.inRender ? "" : undefined}
                    title={`${r.name}${r.value ? `: ${r.value}` : ""}${r.inRender ? ` · sets ${r.props.join(", ")} in this preview` : " · in the source (another variant or state)"} — click to find it in Tokens`}
                    onClick={() => onToken(r.name)}
                  >
                    {r.kind === "color" && r.value ? (
                      <span className="ip-swatch" data-testid="swatch" aria-hidden="true" style={{ background: r.value }} />
                    ) : (
                      <span className="ip-swatch ip-swatch--none" aria-hidden="true" />
                    )}
                    <span className="ip-token-name">{r.name}</span>
                    <span className="ip-token-value">{r.inRender ? r.props.join(", ") : "source"}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <h3 className="ip-comp-h">Instances</h3>
          {d.callSites.length === 0 ? (
            <p className="ip-tokens-note">Not used anywhere in the app yet.</p>
          ) : (
            <>
              <button
                type="button"
                className="ip-toggle"
                onClick={() => {
                  setAsked(d.callSites[0]!.src);
                  onFindInstances(d.callSites.map((s) => s.src));
                }}
              >
                Find instances
              </button>
              {missing && asked === missing ? (
                <p className="ip-tokens-note" role="status">
                  No {`<${d.name}>`} on this page. Go to a page that uses it, then try again.
                </p>
              ) : (
                <p className="ip-tokens-note">Selects every {`<${d.name}>`} on the current page.</p>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
