/**
 * The Layers tab (#235): the page's tree of component instances and stamped
 * elements, sent by the overlay (`inspa:tree`). Hovering a row outlines the
 * element in the canvas, clicking selects it like a canvas click, and the
 * selection's row is opened and highlighted. `LayerBreadcrumbs` shows the
 * selection's ancestors above the canvas. The filter field (#350, ⌘F) narrows the tree to the
 * nodes whose name, tag, text or file match, with their ancestors; ↑/↓ step through the matches,
 * Enter selects one, Esc clears the filter. Dragging a row onto a sibling row, or Alt+Shift+↑/↓ on a
 * focused row (#418), moves it among its siblings through the canvas drag's move edit (#340).
 * With a selection, the "Select matching" card pinned under the tree (#445, ⌥⌘A; #279) says how far it reaches
 * ("3 StatusPills on this screen, 11 across the app", ./matchingCount.ts) and selects every element like it.
 * Each row's eye (#496, on hover; always shown on a hidden row) hides or shows it, the Inspector's Hide
 * toggle applied at once, and the "Hidden only" chip lists only hidden elements (with their ancestors).
 */
import { Icon } from "./Icon.js";
import type { IconName } from "./icons.js";
import { Menu } from "./shell/Menu.js";
import { matchingCount, matchingText } from "./matchingCount.js";
import { useDepthFlags } from "./modes/DepthSwitch.js";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { filterRows, type FilteredRow, type LayerRow, layerMove, layerPath, layerSiblings, layerStep, layerTitle, visibleRows } from "./layers.js";
import type { LayerNode, ReorderPreviewMessage } from "./protocol.js";

const TEXT_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "a", "label", "strong", "em", "small", "th", "td"]);
const FRAME_TAGS = new Set(["main", "section", "nav", "header", "footer", "aside", "article", "form", "div", "ul", "ol", "li", "table", "thead", "tbody", "tr"]);
/** The row icon of a plain element, from its tag: text, a frame, or a box. */
function layerIcon(label: string): IconName {
  const tag = label.trim().split(/[\s.#"]/, 1)[0]?.toLowerCase() ?? "";
  return TEXT_TAGS.has(tag) ? "text" : FRAME_TAGS.has(tag) ? "frame" : "box";
}

export interface LayersPanelProps {
  /** The tree from the overlay, or null before the app sent one. */
  tree: LayerNode[] | null;
  truncated?: boolean;
  /** Node id of the selection. */
  selectedId: string | null;
  /** Multi-select (#257): node ids of every selected element, when more than one is. */
  selectedIds?: readonly string[];
  /** `toggle`: a shift-click, which adds the node to the selection (or removes it). */
  onSelect: (id: string, toggle?: boolean) => void;
  onHover: (id: string | null) => void;
  /** Bumped by ⌘F / "Find layer" (#350): focuses the filter field. */
  findRequest?: number;
  /**
   * Hide (#404): what the UI knows better than the last tree, by `src|usage` (pending
   * Inspector changes, the selection's fresh computed style). Wins over `node.hidden`.
   */
  hiddenOverride?: ReadonlyMap<string, boolean>;
  /**
   * Reorder (#418): a row dropped on a sibling row, or Alt+Shift+↑/↓. Gets the same
   * `inspa:reorder-preview` a canvas drag sends, so the App moves it with `POST /api/move`.
   * Without it, rows can't be dragged.
   */
  onMove?: (msg: ReorderPreviewMessage) => void;
  /** Select matching (#445): the card under the tree while something is selected (#279). */
  onSelectMatching?: () => void;
  /** Its shortcut, as shown (e.g. `⌥⌘A`). */
  selectMatchingKeys?: string;
  /** #279: the selected component's uses across the app (the scope pills' count), when known. */
  selectionUses?: number | undefined;
  /**
   * Eye toggle (#496): hide (`hide` true) or show this row's element, the Inspector's Hide edit applied
   * as one step. Without it rows have no eye.
   */
  onToggleHidden?: (node: LayerNode, hide: boolean) => void;
  /** Its shortcut, as shown (e.g. `⇧⌘H`). */
  toggleHiddenKeys?: string;
}

/** Is this layer's element hidden (`display: none`)? */
export function layerHidden(node: LayerNode, override?: ReadonlyMap<string, boolean>): boolean {
  const o = override?.get(`${node.src}|${node.usage ?? ""}`);
  return o ?? !!node.hidden;
}

/** The label with the matched range wrapped in <mark>. */
/** The row's accessible name: the label plus every other word the row shows (a search's text hit, the "hidden"
 *  badge), so voice-control users can say what they see (WCAG 2.5.3, #1004). */
export function layerRowName(label: string, textHit: string | null, hidden: boolean): string {
  return `${label}${textHit ? ` “${textHit}”` : ""}${hidden ? " hidden" : ""}`;
}

function highlighted(label: string, range: [number, number] | null | undefined) {
  if (!range) return label;
  return (
    <>
      {label.slice(0, range[0])}
      <mark className="ip-layer-mark">{label.slice(range[0], range[1])}</mark>
      {label.slice(range[1])}
    </>
  );
}

export function LayersPanel({ tree, truncated, selectedId, selectedIds, onSelect, onHover, findRequest, hiddenOverride, onMove, onSelectMatching, selectMatchingKeys, selectionUses, onToggleHidden, toggleHiddenKeys }: LayersPanelProps) {
  const { filePaths } = useDepthFlags();
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  /** "Hidden only" (#496): list only hidden elements, with their ancestors as context. */
  const [hiddenOnly, setHiddenOnly] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  /** Reorder (#418): the dragged row, and where it would land (the drop indicator). */
  const dragRef = useRef<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; where: "before" | "after" } | null>(null);

  useEffect(() => {
    if (!findRequest) return;
    findRef.current?.focus();
    findRef.current?.select();
  }, [findRequest]);

  // Selecting on the canvas opens the row's ancestors.
  useEffect(() => {
    if (!tree || !selectedId) return;
    const ancestors = layerPath(tree, selectedId).slice(0, -1).map((n) => n.id);
    if (!ancestors.length) return;
    setOpened((o) => (ancestors.every((id) => o.has(id)) ? o : new Set([...o, ...ancestors])));
    setClosed((c) => (ancestors.some((id) => c.has(id)) ? new Set([...c].filter((id) => !ancestors.includes(id))) : c));
  }, [tree, selectedId]);

  // …and scrolls it into view.
  useEffect(() => {
    if (!selectedId) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-node-id="${selectedId.replace(/"/g, "")}"]`);
    if (row && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  }, [selectedId, opened]);

  // Leaving the panel (or unmounting it) drops the canvas outline.
  useEffect(() => () => onHover(null), [onHover]);

  const toggle = (node: LayerNode, open: boolean) => {
    const id = node.id;
    if (open) {
      setOpened((o) => new Set([...o].filter((x) => x !== id)));
      setClosed((c) => new Set(c).add(id));
    } else {
      setClosed((c) => new Set([...c].filter((x) => x !== id)));
      setOpened((o) => new Set(o).add(id));
    }
  };

  if (!tree) {
    return (
      <section className="ip-layers" aria-label="Layers">
        <p className="ip-tokens-note">Waiting for your app… The tree appears once the app's page has loaded.</p>
      </section>
    );
  }

  const searching = query.trim() !== "";
  const filtering = searching || hiddenOnly;
  const filtered = filtering ? filterRows(tree, query, hiddenOnly ? (n) => layerHidden(n, hiddenOverride) : undefined) : null;
  const rows: Array<LayerRow & { hit?: FilteredRow["hit"] }> = filtered ? filtered.rows : visibleRows(tree, opened, closed);
  const matches = filtered?.matches ?? [];
  const activeId = matches.length ? matches[Math.min(active, matches.length - 1)]! : null;
  const canDrag = !!onMove && !filtering;
  const move = (msg: ReorderPreviewMessage | null, id: string) => {
    if (!msg || !onMove) return;
    // The moved element is the selection, so it stays selected once the app hot-reloads.
    if (id !== selectedId) onSelect(id);
    onMove(msg);
  };
  const endDrag = () => {
    dragRef.current = null;
    setDrop(null);
  };
  const step = (d: number) => {
    if (!matches.length) return;
    const next = (Math.min(active, matches.length - 1) + d + matches.length) % matches.length;
    setActive(next);
    const row = listRef.current?.querySelector<HTMLElement>(`[data-node-id="${matches[next]!.replace(/"/g, "")}"]`);
    if (row && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  };
  return (
    <section className="ip-layers" aria-label="Layers" style={LAYERS_FILL}>
      <div className="ip-layers-find">
        <span className="ip-find-icon" aria-hidden="true">
          <Icon name="search" />
        </span>
        <input
          ref={findRef}
          type="search"
          className="ip-layers-find-input"
          placeholder="Find layer"
          title="Find a layer by name, text or file (⌘/Ctrl+F)"
          aria-label="Find layer"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              step(e.key === "ArrowDown" ? 1 : -1);
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (activeId) onSelect(activeId);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
              setActive(0);
            }
          }}
        />
        <Menu label="Layer filters" testId="layers-more" plain align="end" triggerClass="ip-icon-btn" value={<Icon name="more" />}>
        <button
          type="button"
          className={`ip-link-btn ip-layers-hidden-only${hiddenOnly ? " ip-layers-hidden-only--on" : ""}`}
          data-testid="layers-hidden-only"
          aria-pressed={hiddenOnly}
          title="Show hidden only: list just the hidden (display: none) elements, with their parents"
          onClick={() => {
            setHiddenOnly((h) => !h);
            setActive(0);
          }}
        >
          Hidden only
        </button>
        </Menu>
        {filtering && (
          <span className="ip-layers-find-count" role="status" data-testid="layers-find-count">
            {matches.length === 1 ? "1 match" : `${matches.length} matches`}
          </span>
        )}
      </div>
      {filtering && matches.length === 0 ? (
        <p className="ip-tokens-note">
          {searching ? `No ${hiddenOnly ? "hidden " : ""}layers match “${query.trim()}”.` : "No hidden layers on this page."}
        </p>
      ) : rows.length === 0 ? (
        <p className="ip-tokens-note ip-empty-note">
          No stamped elements on this page. Is the Inspa Vite plugin on for this build?
        </p>
      ) : (
        <div
          ref={listRef}
          className="ip-layers-tree"
          role="tree"
          aria-label="Page layers"
          onMouseLeave={() => onHover(null)}
        >
          {rows.map(({ node, depth, open, hit }) => {
            const selected = node.id === selectedId || !!selectedIds?.includes(node.id);
            const hasKids = node.children.length > 0;
            const hidden = layerHidden(node, hiddenOverride);
            return (
              <div
                key={node.id}
                role="treeitem"
                aria-label={layerRowName(node.label, hit?.textRange && node.text ? node.text : null, hidden)}
                aria-level={depth + 1}
                aria-selected={selected}
                {...(hasKids ? { "aria-expanded": open } : {})}
                data-node-id={node.id}
                data-kind={node.kind}
                className={`ip-layer ip-layer--${node.kind}${selected ? " ip-layer--selected" : ""}${filtering && !hit ? " ip-layer--context" : ""}${node.id === activeId ? " ip-layer--active" : ""}${hidden ? " ip-layer--hidden" : ""}`}
                {...(filtering && hit ? { "data-match": "true" } : {})}
                {...(hidden ? { "data-hidden": "true" } : {})}
                {...(drop?.id === node.id ? { "data-drop": drop.where } : {})}
                style={{ paddingLeft: 4 + depth * 12 }}
                draggable={canDrag}
                onDragStart={(e) => {
                  if (!canDrag) return;
                  dragRef.current = node.id;
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", node.label);
                }}
                onDragOver={(e) => {
                  const from = dragRef.current;
                  if (!from || !tree) return;
                  if (from === node.id || !layerSiblings(tree, from)?.some((n) => n.id === node.id)) {
                    // Not a sibling: no preventDefault, so the browser shows "not allowed".
                    e.dataTransfer.dropEffect = "none";
                    if (drop) setDrop(null);
                    return;
                  }
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  const r = e.currentTarget.getBoundingClientRect();
                  const where = e.clientY < r.top + r.height / 2 ? "before" : "after";
                  const ok = !!layerMove(tree, from, node.id, where);
                  if (!ok) {
                    if (drop) setDrop(null);
                  } else if (drop?.id !== node.id || drop.where !== where) setDrop({ id: node.id, where });
                }}
                onDragLeave={(e) => {
                  // dragleave bubbles up from the label and icons, and fires on the row itself as the pointer
                  // crosses into a child; only clear the drop marker once the pointer has really left the row.
                  const r = e.currentTarget.getBoundingClientRect();
                  const inside = e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom;
                  if (inside || e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                  if (drop?.id === node.id) setDrop(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const from = dragRef.current;
                  const at = drop;
                  endDrag();
                  if (!from || !tree || !at || at.id !== node.id) return;
                  move(layerMove(tree, from, node.id, at.where), from);
                }}
                onDragEnd={endDrag}
                title={layerTitle(node)}
                tabIndex={node.id === selectedId || (!selectedId && depth === 0) ? 0 : -1}
                onMouseEnter={() => onHover(node.id)}
                onClick={(e) => (e.shiftKey ? onSelect(node.id, true) : onSelect(node.id))}
                onKeyDown={(e) => {
                  if (canDrag && tree && e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                    e.preventDefault();
                    e.stopPropagation();
                    move(layerStep(tree, node.id, e.key === "ArrowUp" ? -1 : 1), node.id);
                  } else if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(node.id);
                  } else if (!filtering && hasKids && ((e.key === "ArrowRight" && !open) || (e.key === "ArrowLeft" && open))) {
                    e.preventDefault();
                    toggle(node, open);
                  }
                }}
              >
                {hasKids ? (
                  <button
                    type="button"
                    className="ip-layer-twisty"
                    aria-label={open ? `Collapse ${node.label}` : `Expand ${node.label}`}
                    tabIndex={-1}
                    disabled={filtering}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggle(node, open);
                    }}
                  >
                    <Icon name={open ? "chevron-down" : "chevron-right"} />
                  </button>
                ) : (
                  <span className="ip-layer-twisty" aria-hidden="true" />
                )}
                <span className="ip-layer-icon" aria-hidden="true">
                  <Icon name={node.kind === "component" ? "component" : layerIcon(node.label)} />
                </span>
                <span className="ip-layer-label">
                  {highlighted(node.label, hit?.range)}
                  {hit?.textRange && node.text && (
                    <span className="ip-layer-text" data-testid="layer-text-hit">
                      {" "}“{highlighted(node.text, hit.textRange)}”
                    </span>
                  )}
                </span>
                {hidden && (
                  <span className="ip-layer-hidden" data-testid="layer-hidden" title="Hidden (display: none): click the eye, or select it and turn off Hide in the Inspector, to show it">
                    hidden
                  </span>
                )}
                {onToggleHidden && (
                  <button
                    type="button"
                    className={`ip-layer-eye${hidden ? " ip-layer-eye--hidden" : ""}`}
                    data-testid="layer-eye"
                    aria-label={hidden ? `Show ${node.label}` : `Hide ${node.label}`}
                    aria-pressed={hidden}
                    title={`${hidden ? "Show this element again" : "Hide this element (display: none)"}${toggleHiddenKeys ? ` (${toggleHiddenKeys} on the selection)` : ""}`}
                    tabIndex={-1}
                    draggable={false}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleHidden(node, !hidden);
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" />
                      <circle cx="8" cy="8" r="2" />
                      {hidden && <path d="M2.5 13.5l11-11" />}
                    </svg>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {truncated && <p className="ip-tokens-note">Large page: only the first part of the tree is shown.</p>}
      {onSelectMatching && !filtering && selectedId && (
        <div className="ip-layers-matching-foot" data-testid="layers-select-matching-foot" style={MATCHING_FOOT}>
          <SelectMatchingCard
            count={matchingCount(tree, selectedId, { uses: selectionUses, truncated })}
            filePaths={filePaths}
            keys={selectMatchingKeys}
            onClick={onSelectMatching}
          />
        </div>
      )}
    </section>
  );
}

/**
 * #279 (C04): the card is pinned to the foot of the Layers pane, the tree scrolling above it, so it is in view
 * whatever the tree's length (the panel body is the scroller: sticky to its bottom, pushed down by the section
 * filling the body when the tree is short). Layout only, inline so the kit lane can move it into layers.css
 * with the card's own look (`.ip-layers-matching`).
 */
const LAYERS_FILL: CSSProperties = { minHeight: "100%" };
const MATCHING_FOOT: CSSProperties = {
  position: "sticky",
  bottom: 0,
  zIndex: "var(--ip-z-raised)",
  marginTop: "auto",
  padding: "var(--ip-space-8) var(--ip-panel-pad-x)",
  background: "var(--paper)",
};

/**
 * #279 (C04): "Select matching · 3 StatusPills on this screen, 11 across the app" under the tree. Clicking it
 * does what ⌥⌘A does: the selection's source line, and pressed again, every instance of the component.
 */
function SelectMatchingCard({ count, filePaths, keys, onClick }: { count: ReturnType<typeof matchingCount>; filePaths: boolean; keys: string | undefined; onClick: () => void }) {
  const reach = count ? matchingText(count, filePaths) : null;
  return (
    <button
      type="button"
      className="ip-lib-card ip-layers-matching"
      data-testid="layers-select-matching"
      title={`Select every element like the selection: same source line, then every instance of the component${keys ? ` (${keys})` : ""}`}
      onClick={onClick}
    >
      <span className="ip-lib-card-name">Select matching</span>
      {reach && (
        <span className="ip-lib-card-uses" data-testid="layers-select-matching-reach">
          {reach}
        </span>
      )}
    </button>
  );
}

export interface LayerBreadcrumbsProps {
  tree: LayerNode[] | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** The selection's ancestors, top to bottom; clicking a crumb selects that ancestor. */
export function LayerBreadcrumbs({ tree, selectedId, onSelect }: LayerBreadcrumbsProps) {
  const path = tree ? layerPath(tree, selectedId) : [];
  if (path.length === 0) return null;
  return (
    <nav className="ip-crumbs" aria-label="Selection path" data-testid="layer-breadcrumbs">
      <ol>
        {path.map((n, i) => {
          const last = i === path.length - 1;
          return (
            <li key={n.id}>
              {last ? (
                <span className={`ip-crumb ip-crumb--${n.kind}`} aria-current="true" title={layerTitle(n)}>
                  {n.label}
                </span>
              ) : (
                <button
                  type="button"
                  className={`ip-crumb ip-crumb--${n.kind}`}
                  title={layerTitle(n)}
                  onClick={() => onSelect(n.id)}
                >
                  {n.label}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
