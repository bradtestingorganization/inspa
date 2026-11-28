/**
 * Components on the canvas (#1377): a component from the System library placed on the canvas
 * home as a node. The node is a card that renders the real component through the Vite plugin's
 * harness (the Library's single render): a grid with one row per variant prop value and one
 * column per state (Default, Hover, Disabled where it applies). Hot reload reaches the harness
 * pages as it reaches the screens, so an edit to the component updates the node with no extra work.
 *
 * - **+ Component** (`ComponentPicker`) lists the library; drag an entry onto the canvas, or use
 *   its **Add to canvas**. The editor's System tab has the same Add to canvas (LibraryPanel).
 * - The rows are detected from the component's prop types and shown as detected until the
 *   designer confirms or edits them: nothing is inferred silently. Confirmed rows are saved with
 *   the node in `.inspa/workspace.json`.
 * - The title shows the name, file, usage count, how many live screens show it, and the design
 *   check result for the component (its harness page, asked through a hidden frame).
 * - Selecting a node outlines every instance of the component on the live screens (their frames
 *   are asked for their stamped elements, `inspa:get-boxes`); double-click opens the component
 *   view in the editor.
 * - A Next app has no harness page yet (#1219): the node and the picker say so.
 */
import { type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { cellUrl, type GridComponent, gridColumns, gridRows, gridSize, harnessNote, instancesOf, nodeRows, rowChoices, screensWith } from "./canvasComponents.js";
import {
  type Camera,
  COMPONENT_CELL,
  COMPONENT_LABEL_W,
  type ComponentNode,
  type ComponentRow,
  type Screen,
  type Section,
  TITLE_BAR,
  TITLE_HEIGHT,
} from "./canvasModel.js";
import { type CatalogComponent, type CatalogDetail, type ComponentView, filterComponents, harnessUrl, usesText } from "./components.js";
import { chipText, designCheck } from "./designCheckModel.js";
import { FrameProbe } from "./FrameProbe.js";
import { Icon } from "./Icon.js";
import { Popover } from "./kit/index.js";
import { libraryComponents } from "./library.js";
import { HOT_UPDATE_MESSAGE, type MarkBox, PROTOCOL_VERSION } from "./protocol.js";
import type { Token } from "./tokens.js";

/** What the canvas home needs from the component library, passed through Home (#1377). */
export interface CanvasLibrary {
  /** The catalog (`GET /api/components`). */
  list: CatalogComponent[];
  /** False when the app has no harness page (a Next app, #1219). */
  harness: boolean;
  loadDetail: (id: string) => Promise<CatalogDetail>;
  /** The project's tokens, for a component's design check; omitted = not checked. */
  loadTokens?: () => Promise<Token[]>;
  /** Open the component view in the editor. */
  onOpen: (c: ComponentView) => void;
}

// ---- Dragging a component onto the canvas ----

export const COMPONENT_DRAG_TYPE = "application/x-inspa-component";

/** The component a drag carries, or null for any other drag. */
export function readComponentDrag(dt: Pick<DataTransfer, "getData"> | null): ComponentView | null {
  try {
    const raw = dt?.getData(COMPONENT_DRAG_TYPE);
    if (!raw) return null;
    const o = JSON.parse(raw) as { name?: unknown; file?: unknown };
    return typeof o.name === "string" && o.name && typeof o.file === "string" && o.file ? { name: o.name, file: o.file } : null;
  } catch {
    return null;
  }
}

/** Is this a component being dragged? (`getData` is empty until the drop, so the types are what tells.) */
export const isComponentDrag = (e: ReactDragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes(COMPONENT_DRAG_TYPE);

// ---- + Component: the library, to drag from or add with a button ----

export interface ComponentPickerProps {
  library: CanvasLibrary;
  /** Is this component on the canvas already? */
  has: (c: ComponentView) => boolean;
  /** Add to canvas (no position: placed in free space, then shown). */
  onAdd: (c: CatalogComponent) => void;
}

export function ComponentPicker({ library, has, onAdd }: ComponentPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const { shared, reused } = useMemo(() => libraryComponents(filterComponents(library.list, query)), [library.list, query]);
  const items = [...shared, ...reused];
  const note = harnessNote(library.harness);
  return (
    <Popover
      trigger={
        <button type="button" className="ip-toggle ip-tool-btn" data-testid="canvas-add-component" title="Put a component from your library on the canvas as a live grid of its variants">
          <Icon name="component" />
          <span className="ip-sr-only">+ Component</span>
        </button>
      }
      open={open}
      onOpenChange={setOpen}
      aria-label="Add a component to the canvas"
      className="ip-cnode-picker"
      initialFocus={search}
    >
      {note ? (
        <p className="ip-note" data-testid="component-not-in-next">
          {note} Components on the canvas need the component harness, which only Vite projects have for now.
        </p>
      ) : (
        <>
          <input ref={search} type="search" className="ip-comps-search" placeholder="Search your components" aria-label="Search your components" value={query} onChange={(e) => setQuery(e.target.value)} />
          {!items.length && <p className="ip-note">{query ? `No components match “${query}”.` : "No shared components yet."}</p>}
          <ul className="ip-cnode-list" aria-label="Components">
            {items.map((c) => {
              const on = has(c);
              return (
                <li
                  key={`${c.file}#${c.name}`}
                  className="ip-cnode-item"
                  data-testid="component-item"
                  data-name={c.name}
                  draggable={!on}
                  title={on ? "Already on the canvas" : "Drag onto the canvas, or use Add to canvas"}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(COMPONENT_DRAG_TYPE, JSON.stringify({ name: c.name, file: c.file }));
                    e.dataTransfer.setData("text/plain", c.name);
                    e.dataTransfer.effectAllowed = "copy";
                  }}
                >
                  <Icon name="component" />
                  <span className="ip-cnode-item-name">{c.name}</span>
                  <span className="ip-muted">{usesText(c.uses)}</span>
                  <button
                    type="button"
                    className="ip-link-btn"
                    data-testid="component-add"
                    aria-label={on ? `Show ${c.name} on the canvas` : `Add ${c.name} to the canvas`}
                    onClick={() => {
                      onAdd(c);
                      setOpen(false);
                    }}
                  >
                    {on ? "Show" : "Add to canvas"}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Popover>
  );
}

// ---- The nodes on the canvas ----

export interface CanvasComponentNodesProps {
  nodes: ComponentNode[];
  sections: Section[];
  /** A section being dragged: its nodes are drawn moved with it. */
  sectionDrag?: { section: string; dx: number; dy: number } | null;
  /** The screens as drawn (a drag's offset applied), for the instance outlines. */
  screens: Screen[];
  /** Each live screen's frame, by screen id. */
  frames: () => ReadonlyMap<string, HTMLIFrameElement>;
  library: CanvasLibrary;
  appUrl: string | null | undefined;
  cam: Camera;
  chrome: number;
  reloadKey: number;
  /** Select this node (a new object = a new request), e.g. right after it was added. */
  focus?: { id: string } | null;
  /** A node was selected: the canvas clears its own selection. */
  onSelect: () => void;
  onMove: (id: string, dx: number, dy: number) => void;
  onRemove: (id: string) => void;
  /** The designer confirmed or edited the rows. */
  onRows: (id: string, rows: ComponentRow[], size: { w: number; h: number }) => void;
  /** The card's size follows its grid (known once the component's details have loaded); not an undo step. */
  onResize: (id: string, size: { w: number; h: number }) => void;
}

/** How often the live screens are asked where the component's instances are, in ms. */
const INSTANCE_POLL_MS = 1500;

export function CanvasComponentNodes({ nodes, sections, sectionDrag, screens, frames, library, appUrl, cam, chrome, reloadKey, focus, onSelect, onMove, onRemove, onRows, onResize }: CanvasComponentNodesProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const gesture = useRef<{ id: string; sx: number; sy: number } | null>(null);
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const has = nodes.length > 0;
  // A hot update in any app frame (a live screen reports it, #1372) reloads the nodes' cells: the harness page
  // does not always take the update by itself, and a node must show the code as it is now (#1377).
  const [hot, setHot] = useState(0);
  useEffect(() => {
    if (!has) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onMessage = (e: MessageEvent) => {
      const type = (e.data as { type?: unknown } | null)?.type;
      if (type !== HOT_UPDATE_MESSAGE) return;
      clearTimeout(timer);
      timer = setTimeout(() => setHot((n) => n + 1), 200);
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
    };
  }, [has]);

  useEffect(() => {
    if (focus) setSelected(focus.id);
  }, [focus]);
  // A press anywhere but on a node deselects it.
  useEffect(() => {
    if (!selected) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement | null)?.closest?.("[data-cnode]")) setSelected(null);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [selected]);
  useEffect(() => {
    if (!has || tokens || !library.loadTokens) return;
    let live = true;
    library.loadTokens().then(
      (t) => live && setTokens(t),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [has, tokens, library]);

  const boxes = useInstanceBoxes(has, frames, nodes);
  const liveScreens = Object.keys(boxes).length;

  const shifted = (n: ComponentNode): ComponentNode => {
    if (drag?.id === n.id) return { ...n, x: n.x + drag.dx, y: n.y + drag.dy };
    if (sectionDrag && sections.find((s) => s.id === sectionDrag.section)?.components?.includes(n.id)) return { ...n, x: n.x + sectionDrag.dx, y: n.y + sectionDrag.dy };
    return n;
  };
  const onTitleDown = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0) return;
    gesture.current = { id, sx: e.clientX, sy: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onTitleMove = (e: ReactPointerEvent) => {
    const g = gesture.current;
    if (g) setDrag({ id: g.id, dx: (e.clientX - g.sx) / cam.zoom, dy: (e.clientY - g.sy) / cam.zoom });
  };
  const onTitleUp = () => {
    const g = gesture.current;
    gesture.current = null;
    if (g && drag && (Math.round(drag.dx) !== 0 || Math.round(drag.dy) !== 0)) onMove(g.id, drag.dx, drag.dy);
    setDrag(null);
  };

  if (!has) return null;
  const selectedNode = nodes.find((n) => n.id === selected);
  return (
    <>
      {nodes.map((n0) => {
        const n = shifted(n0);
        return (
          <ComponentNodeView
            key={n.id}
            node={n}
            library={library}
            appUrl={appUrl}
            tokens={tokens}
            // Preload, as the screens (Canvas.tsx): a node's cells run from the start and are never unmounted by a pan
            // or a zoom (they reloaded every time the node crossed the view's edge or MIN_LIVE_ZOOM).
            live
            chrome={chrome}
            reloadKey={reloadKey * 1000 + hot}
            selected={selected === n.id}
            screens={screensWith(boxes, n)}
            liveScreens={liveScreens}
            onSelect={() => {
              setSelected(n.id);
              onSelect();
            }}
            onTitleDown={(e) => onTitleDown(e, n.id)}
            onTitleMove={onTitleMove}
            onTitleUp={onTitleUp}
            onRemove={() => {
              setSelected(null);
              onRemove(n.id);
            }}
            onRows={(rows, s) => onRows(n.id, rows, s)}
            onResize={(s) => onResize(n.id, s)}
          />
        );
      })}
      {/* Selecting a node outlines every instance of its component on the live screens. */}
      {selectedNode &&
        screens.map((s) => {
          const found = instancesOf(boxes[s.id] ?? [], selectedNode);
          if (!found.length) return null;
          return (
            <div key={s.id} className="ip-cnode-instances" data-testid="component-instances" data-screen-id={s.id} aria-hidden="true" style={{ left: s.x, top: s.y, width: s.w, height: s.h }}>
              {found.map((b, i) => (
                <span key={i} className="ip-marquee ip-cnode-instance" data-testid="component-instance" style={{ left: b.x, top: b.y, width: b.width, height: b.height }} />
              ))}
            </div>
          );
        })}
    </>
  );
}

/**
 * Where the nodes' components are on the live screens: every `INSTANCE_POLL_MS` each screen's
 * frame is asked for its stamped elements, and the instance roots of the nodes' components are
 * kept, by screen id. A screen without a live frame (off-screen, a screenshot) has no entry.
 */
function useInstanceBoxes(on: boolean, frames: () => ReadonlyMap<string, HTMLIFrameElement>, nodes: readonly ComponentNode[]): Record<string, MarkBox[]> {
  const [boxes, setBoxes] = useState<Record<string, MarkBox[]>>({});
  const live = useRef({ frames, nodes });
  live.current = { frames, nodes };
  useEffect(() => {
    if (!on) return;
    let n = 0;
    const ask = () => {
      n++;
      const map = live.current.frames();
      // Screens whose frame went away (scrolled out of view) are forgotten.
      setBoxes((cur) => {
        const gone = Object.keys(cur).filter((id) => !map.get(id)?.isConnected);
        if (!gone.length) return cur;
        const next = { ...cur };
        for (const id of gone) delete next[id];
        return next;
      });
      for (const [, f] of map) f.contentWindow?.postMessage({ type: "inspa:get-boxes", version: PROTOCOL_VERSION, requestId: `cnode-${n}` }, "*");
    };
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { type?: unknown; version?: unknown; requestId?: unknown; boxes?: unknown } | null;
      if (!msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION || msg.type !== "inspa:boxes") return;
      if (typeof msg.requestId !== "string" || !msg.requestId.startsWith("cnode-") || !Array.isArray(msg.boxes)) return;
      const id = [...live.current.frames()].find(([, f]) => f.contentWindow === e.source)?.[0];
      if (!id) return;
      const all = (msg.boxes as MarkBox[]).filter((b) => b && typeof b.src === "string" && typeof b.x === "number");
      const mine = live.current.nodes.flatMap((node) => instancesOf(all, node));
      setBoxes((cur) => (JSON.stringify(cur[id]) === JSON.stringify(mine) ? cur : { ...cur, [id]: mine }));
    };
    window.addEventListener("message", onMessage);
    ask();
    const timer = setInterval(ask, INSTANCE_POLL_MS);
    return () => {
      window.removeEventListener("message", onMessage);
      clearInterval(timer);
    };
  }, [on]);
  return on ? boxes : {};
}

type Load<T> = { kind: "loading" } | { kind: "ok"; value: T } | { kind: "error"; message: string };

function ComponentNodeView({
  node,
  library,
  appUrl,
  tokens,
  live,
  chrome,
  reloadKey,
  selected,
  screens,
  liveScreens,
  onSelect,
  onTitleDown,
  onTitleMove,
  onTitleUp,
  onRemove,
  onRows,
  onResize,
}: {
  node: ComponentNode;
  library: CanvasLibrary;
  appUrl: string | null | undefined;
  tokens: Token[] | null;
  live: boolean;
  chrome: number;
  reloadKey: number;
  selected: boolean;
  screens: number;
  liveScreens: number;
  onSelect: () => void;
  onTitleDown: (e: ReactPointerEvent) => void;
  onTitleMove: (e: ReactPointerEvent) => void;
  onTitleUp: () => void;
  onRemove: () => void;
  onRows: (rows: ComponentRow[], size: { w: number; h: number }) => void;
  onResize: (size: { w: number; h: number }) => void;
}) {
  const [state, setState] = useState<Load<CatalogDetail>>({ kind: "loading" });
  /** Edit rows: the choices ticked so far; null = not editing. */
  const [editing, setEditing] = useState<ComponentRow[] | null>(null);
  /** The component's design check: off-system values on its harness page; null = not known (yet). */
  const [check, setCheck] = useState<{ key: string; count: number | null } | null>(null);
  const [seen, setSeen] = useState(live);
  useEffect(() => {
    if (live) setSeen(true);
  }, [live]);
  const note = harnessNote(library.harness);

  // The details (props, call sites) are read again after a hot reload: an edit may have added a variant.
  useEffect(() => {
    let alive = true;
    library.loadDetail(`${node.file}#${node.name}`).then(
      (value) => alive && setState({ kind: "ok", value }),
      (e: unknown) => alive && setState((cur) => (cur.kind === "ok" ? cur : { kind: "error", message: e instanceof Error ? e.message : String(e) })),
    );
    return () => {
      alive = false;
    };
  }, [node.name, node.file, reloadKey, library.loadDetail]);

  const d = state.kind === "ok" ? state.value : null;
  const entry: GridComponent | null = d ?? library.list.find((c) => c.name === node.name && c.file === node.file) ?? null;
  const sites = d?.callSites ?? [];
  const { rows, confirmed } = entry ? nodeRows(node, entry, sites) : { rows: node.rows ?? [], confirmed: !!node.rows };
  const cols = entry ? gridColumns(entry) : [{ id: null, label: "Default" }];
  const grid = gridRows(rows);
  // The card takes its grid's size once the component is known.
  const want = d ? gridSize(rows, d) : null;
  useEffect(() => {
    if (want && (want.w !== node.w || want.h !== node.h)) onResize(want);
  }, [want?.w, want?.h, node.w, node.h]);

  const uses = d?.uses ?? library.list.find((c) => c.name === node.name && c.file === node.file)?.uses;
  const view: ComponentView = { name: node.name, file: node.file };
  const probeUrl = !note && appUrl && tokens && seen ? harnessUrl(appUrl, view) : null;
  const checkKey = `${probeUrl}|${reloadKey}`;
  const checked = check?.key === checkKey ? check.count : undefined;
  const open = () => library.onOpen(view);
  const choices = d ? rowChoices(d, sites) : [];

  return (
    <div
      className="ip-screen ip-cnode"
      data-testid="canvas-component"
      data-cnode={node.id}
      data-name={node.name}
      data-selected={selected || undefined}
      data-confirmed={confirmed || undefined}
      role="group"
      tabIndex={0}
      aria-label={`Component ${node.name}. Double-click to open it in the editor.`}
      style={{ left: node.x, top: node.y - TITLE_BAR, width: node.w, paddingTop: TITLE_BAR }}
      onPointerDown={(e) => {
        // The canvas must not start a pan or a marquee from a node.
        e.stopPropagation();
        onSelect();
      }}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).closest("button, input, label, select")) open();
      }}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest("input, select, textarea")) return;
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          e.stopPropagation();
          open();
        } else if ((e.key === "Delete" || e.key === "Backspace") && e.target === e.currentTarget) {
          e.preventDefault();
          e.stopPropagation();
          onRemove();
        }
      }}
    >
      <div
        className="ip-screen-title ip-cnode-title"
        data-testid="canvas-component-title"
        style={{ width: node.w / chrome, height: TITLE_HEIGHT, top: TITLE_BAR - TITLE_HEIGHT, transform: `scale(${chrome})` }}
        onPointerDown={onTitleDown}
        onPointerMove={onTitleMove}
        onPointerUp={onTitleUp}
        onPointerCancel={onTitleUp}
      >
        <Icon name="component" />
        <span className="ip-screen-name">{`<${node.name}>`}</span>
        <span className="ip-screen-meta" data-testid="component-meta">
          {node.file}
          {uses !== undefined ? ` · ${usesText(uses)}` : ""}
          {liveScreens ? ` · on ${screens} of ${liveScreens} live screen${liveScreens === 1 ? "" : "s"}` : ""}
        </span>
        {checked !== undefined && (
          <span className="ip-cnode-check" data-testid="component-check" data-off={checked || undefined} title="Design check for this component: values that are not one of your tokens">
            {checked === null ? "Not checked" : chipText(checked)}
          </span>
        )}
        <span className="ip-title-actions">
          <button type="button" className="ip-link-btn" aria-label={`Open ${node.name} in the editor`} onPointerDown={(e) => e.stopPropagation()} onClick={open}>
            Open
          </button>
          <button type="button" className="ip-link-btn" aria-label={`Remove ${node.name} from the canvas`} onPointerDown={(e) => e.stopPropagation()} onClick={onRemove}>
            Remove
          </button>
        </span>
      </div>
      <div className="ip-screen-body ip-cnode-card" style={{ height: node.h }}>
        <div className="ip-cnode-head">
          <div className="ip-cnode-facts">
            <strong>{`<${node.name}>`}</strong>
            <code>{d ? `${d.file}:${d.line}` : node.file}</code>
            <span data-testid="component-uses">{uses !== undefined ? usesText(uses) : "…"}</span>
            <span data-testid="component-screens" title="Counted on the screens that are live on the canvas now">
              {liveScreens ? `On ${screens} of ${liveScreens} live screen${liveScreens === 1 ? "" : "s"}` : "No live screens to count on"}
            </span>
          </div>
          {state.kind === "error" && (
            <p className="ip-cnode-note" role="alert">
              Could not read {node.name}: {state.message}
            </p>
          )}
          {d && !note && (
            <div className="ip-cnode-rows" data-testid="component-rows" data-confirmed={confirmed || undefined}>
              <span>
                {confirmed ? "Rows" : "Detected rows"}:{" "}
                {rows.length ? rows.map((r) => `${r.prop} (${r.values.join(", ")})`).join("; ") : "none: this component has no variant props, so it has one row"}
                {confirmed ? "." : ". From the prop types. Confirm them, or choose your own."}
              </span>
              {!confirmed && (
                <button type="button" className="ip-toggle" data-testid="component-rows-confirm" onClick={() => onRows(rows, gridSize(rows, d))}>
                  Confirm
                </button>
              )}
              {choices.length > 0 && (
                <button type="button" className="ip-toggle" data-testid="component-rows-edit" aria-expanded={!!editing} onClick={() => setEditing(editing ? null : rows.map((r) => ({ prop: r.prop, values: [...r.values] })))}>
                  Edit rows
                </button>
              )}
            </div>
          )}
        </div>
        {note ? (
          <p className="ip-cnode-note" data-testid="component-not-in-next">
            {note} This node will draw <code>{`<${node.name}>`}</code> once the component harness works in Next projects.
          </p>
        ) : (
          <div className="ip-cnode-grid" data-testid="component-grid" style={{ gridTemplateColumns: `${COMPONENT_LABEL_W}px repeat(${cols.length}, ${COMPONENT_CELL.w}px)` }}>
            <span className="ip-cnode-corner" />
            {cols.map((c) => (
              <span key={c.label} className="ip-cnode-col" data-testid="component-col">
                {c.label}
              </span>
            ))}
            {grid.map((row) => [
              <span key={`${row.label}:label`} className="ip-cnode-rowlabel" data-testid="component-row" data-value={row.value ?? ""}>
                {row.label}
              </span>,
              ...cols.map((col) => {
                const url = entry && live ? cellUrl(appUrl ?? null, entry, sites, row, col) : null;
                return (
                  <span key={`${row.label}:${col.label}`} className="ip-cnode-cell" data-testid="component-cell" data-state={col.id ?? "default"} style={{ height: COMPONENT_CELL.h }}>
                    {url ? (
                      <iframe key={`${url}|${reloadKey}`} src={url} title={`${node.name}, ${row.label}, ${col.label}`} tabIndex={-1} loading="lazy" sandbox="allow-scripts allow-same-origin" />
                    ) : (
                      <span className="ip-muted">{appUrl ? "" : "Waiting for your app"}</span>
                    )}
                  </span>
                );
              }),
            ])}
          </div>
        )}
        {editing && d && (
          <form
            className="ip-cnode-edit"
            data-testid="component-rows-form"
            aria-label={`Rows of ${node.name}`}
            onSubmit={(e) => {
              e.preventDefault();
              const next = editing.filter((r) => r.values.length);
              onRows(next, gridSize(next, d));
              setEditing(null);
            }}
          >
            <p className="ip-note">Choose the rows of this grid: one row per value you tick.</p>
            {choices.map((c) => (
              <fieldset key={c.prop} className="ip-cnode-edit-prop">
                <legend>
                  <code>{c.prop}</code>
                </legend>
                {c.values.map((v) => {
                  const on = !!editing.find((r) => r.prop === c.prop)?.values.includes(v);
                  return (
                    <label key={v}>
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={(e) => {
                          const cur = editing.find((r) => r.prop === c.prop)?.values ?? [];
                          // Keep the component's own order of values.
                          const values = c.values.filter((x) => (x === v ? e.target.checked : cur.includes(x)));
                          const others = editing.filter((r) => r.prop !== c.prop);
                          setEditing(choices.flatMap((ch) => (ch.prop === c.prop ? (values.length ? [{ prop: c.prop, values }] : []) : others.filter((r) => r.prop === ch.prop))));
                        }}
                      />{" "}
                      {v === "true" ? "on" : v}
                    </label>
                  );
                })}
              </fieldset>
            ))}
            <div className="ip-cnode-edit-foot">
              <button type="button" className="ip-toggle" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button type="submit" className="ip-submit" data-testid="component-rows-save">
                Save rows
              </button>
            </div>
          </form>
        )}
      </div>
      {/* The component's design check: its harness page is asked for its audit facts, unseen. */}
      {probeUrl && checked === undefined && (
        <FrameProbe
          key={checkKey}
          url={probeUrl}
          audit
          onDone={(r) => setCheck({ key: checkKey, count: r.audit && tokens ? designCheck(r.audit, tokens).open.length : null })}
        />
      )}
    </div>
  );
}
