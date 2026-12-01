/**
 * The Layers panel (master doc › E08 Panels, PN-4; ⌘3, hidden in Simple by the rail's store): the selected screen's
 * tree as the code has it, from the frame's `inspa:tree` (tree.ts turns it into rows). ◇ components, □ elements,
 * quoted text; rows indent 12 px per depth and their twisties open and close. It is joined both ways to the canvas
 * selection through the overlay store (overlayLink.ts): hovering a row outlines the element (OV-1), a click selects it
 * (⇧ adds), and a selection made on the canvas highlights its row, opens the tree to it and scrolls it into view. The
 * selected component's row says how far Select matching reaches ("3 like this", matchingCount.ts from #279).
 *
 * States: "Select something in a frame" with no live frame selected; skeleton rows while the tree is asked (shown
 * only after 300 ms, the kit's); an error when the frame doesn't answer `inspa:get-tree`, with Try again.
 *
 * SY-2: the rows are a `role="tree"`, one tab stop; ↑ ↓ Home End move, ← folds (or goes to the parent), → opens (or
 * goes to the first child), ↵ selects.
 *
 * Each row's eye hides or shows it (the Inspector's Hide, `display: none`, written through `writeStyle`); "Hidden"
 * lists only the hidden ones with their ancestors. Drag a row onto a sibling to reorder (OV-8; `POST /api/move`, one
 * step), or Alt+Shift+↑ ↓ on it; a row of a list (`.map`) doesn't move, a note says why. The selected component's row
 * says how far Select matching reaches ("3 here, 11 across the app"), and clicking it selects them (again: every
 * instance of the component).
 *
 * TODO(#504): lock on hover, through OV-11's lock, once #504 is on main.
 */
import "./layers.css";
import { DrawnLayers } from "../scene/DrawnLayers.js";
import type { LayerNode } from "@inspa/protocol";
import { dur, prefersReducedMotion, springLinear, springs } from "@inspa/kit/motion";
import { revealRow } from "./scrollRow.js";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { GlideHover } from "../surfaces/GlideHover.js";
import { createBridge, frameOrigin, type Bridge } from "../overlay/bridge.js";
import { sameElement, type ElementRef } from "../overlay/selection.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import "../panels/commands.js";
import { SearchGlyph } from "../panels/icons.js";
import { PanelHeader } from "../panels/PanelHeader.js";
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { registerMenu } from "../surfaces/menu.js";
import { openMenu } from "../surfaces/Surfaces.js";
import { matchingCount } from "./matchingCount.js";
import { layerRowItems } from "./rowMenu.js";
import { onOverlayLink, overlayLink, type OverlayLink } from "./overlayLink.js";
import {
  flatten,
  markParts,
  moveRequest,
  nodeOfRef,
  pathTo,
  refOfNode,
  rowName,
  rowText,
  searchTree,
  stepRequest,
  type LayerRow,
  type MoveRequest,
} from "./tree.js";

/** How long the frame has to answer `inspa:get-tree` before the panel says it didn't. */
export const TREE_TIMEOUT_MS = 4000;
const SKELETON = ["52%", "40%", "60%", "46%", "36%"];

type TreeState = { status: "loading" } | { status: "error" } | { status: "ready"; nodes: LayerNode[]; truncated: boolean };

/** The overlay store's link for this window, kept current. */
function useOverlayLink(): OverlayLink | null {
  const view = useViewApi();
  const [link, setLink] = useState(() => overlayLink(view));
  useEffect(() => {
    setLink(overlayLink(view));
    return onOverlayLink(view, () => setLink(overlayLink(view)));
  }, [view]);
  return link;
}

/** The overlay store's selection, or none without a link. */
function useSelection(link: OverlayLink | null): readonly ElementRef[] {
  const [sel, setSel] = useState<readonly ElementRef[]>(() => link?.store.getState().selection ?? []);
  useEffect(() => {
    if (!link) return setSel([]);
    setSel(link.store.getState().selection);
    return link.store.subscribe((s, prev) => {
      if (s.selection !== prev.selection) setSel(s.selection);
    });
  }, [link]);
  return sel;
}

/** The frame element's iframe, matched on the dataset (no selector escaping). */
export function iframeOf(id: string): HTMLIFrameElement | null {
  for (const f of document.querySelectorAll<HTMLElement>("[data-frame]")) if (f.dataset.frame === id) return f.querySelector("iframe");
  return null;
}

/** The live tree of frame `id` at `src`: asked on mount, on Try again, and again whenever the frame loads. */
export function useFrameTree(id: string | null, src: string | null, attempt: number): { tree: TreeState; bridge: Bridge | null } {
  const [tree, setTree] = useState<TreeState>({ status: "loading" });
  const [bridge, setBridge] = useState<Bridge | null>(null);
  useEffect(() => {
    if (!id || !src) return;
    const origin = frameOrigin(src, location.href);
    if (!origin) {
      setTree({ status: "error" });
      return;
    }
    setTree({ status: "loading" });
    const b = createBridge(window, () => iframeOf(id)?.contentWindow, origin);
    setBridge(b);
    let answered = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      b.post({ type: "inspa:get-tree", version: PROTOCOL_VERSION });
      if (!answered && !timer) timer = setTimeout(() => !answered && setTree({ status: "error" }), TREE_TIMEOUT_MS);
    };
    b.onMessage((m) => {
      if (m.type === "inspa:tree") {
        answered = true;
        if (timer) clearTimeout(timer);
        setTree({ status: "ready", nodes: m.nodes, truncated: !!m.truncated });
      } else if (m.type === "inspa:ready") ask();
    });
    const onLoad = (e: Event) => {
      if (e.target instanceof HTMLIFrameElement && e.target === iframeOf(id)) ask();
    };
    document.addEventListener("load", onLoad, true);
    ask();
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("load", onLoad, true);
      b.close();
      setBridge(null);
    };
  }, [id, src, attempt]);
  return { tree, bridge };
}

export function LayersPanel({ title, onClose }: { title: string; onClose: () => void }) {
  const selectedFrame = useView((s) => s.selected);
  const frames = useDoc((s) => s.frames);
  const frame = frames.find((f) => f.id === selectedFrame);
  const live = frame && !frame.draft && frame.src ? frame : undefined;
  return (
    <>
      <PanelHeader title={title} scope={live?.name} onClose={onClose} />
      <DrawnLayers />
      {live ? (
        <FrameLayers key={live.id} frameId={live.id} src={live.src!} title={title} />
      ) : (
        <div className="v-list">
          <div className="v-pstate" data-testid="layers-empty">
            <b>Select something in a frame</b>
            <span>Its screen's tree shows here, as the code has it.</span>
          </div>
        </div>
      )}
    </>
  );
}

function FrameLayers({ frameId, src, title }: { frameId: string; src: string; title: string }) {
  const [attempt, setAttempt] = useState(0);
  const { tree, bridge } = useFrameTree(frameId, src, attempt);
  const link = useOverlayLink();
  const selection = useSelection(link);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [active, setActive] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useRowFlip(list);
  const uid = useId();
  const { writeStyle, getUses, panels } = useCommands();
  const moveElement = panels?.moveElement;
  const [hiddenOnly, setHiddenOnly] = useState(false);
  // A hide or show the page hasn't drawn yet (the tree comes back after the hot update), by node id.
  const [override, setOverride] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [note, setNote] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; where: "before" | "after" } | null>(null);
  const [matchScope, setMatchScope] = useState<"line" | "component">("line");

  const nodes = tree.status === "ready" ? tree.nodes : null;
  const truncated = tree.status === "ready" && tree.truncated;

  // The selection's rows: the overlay's elements on this frame, found in the tree by source location.
  const selectedIds = useMemo(() => {
    const ids: string[] = [];
    if (!nodes) return ids;
    for (const e of selection) {
      if (e.frameId !== frameId) continue;
      const n = nodeOfRef(nodes, e.src, e.nth);
      if (n) ids.push(n.id);
    }
    return ids;
  }, [nodes, selection, frameId]);
  const primary = selectedIds[0] ?? null;

  // Opens itself to the selection: its ancestors open, then its row scrolls into view.
  useEffect(() => {
    if (!nodes || !primary) return;
    const trail = pathTo(nodes, primary);
    if (!trail?.length) return;
    setOpen((o) => (trail.every((t) => o.has(t)) ? o : new Set([...o, ...trail])));
  }, [nodes, primary]);
  useEffect(() => {
    if (!primary) return;
    const el = [...(list.current?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? [])].find((r) => r.dataset.nodeId === primary);
    // MO-LS-8: a smooth scroll of the tree's own scroller (a jump under reduced motion); nothing around it scrolls.
    if (el) revealRow(el, list.current?.closest(".ed-side") ?? null, prefersReducedMotion());
  }, [primary, open]);

  // First look: the top two levels open.
  useEffect(() => {
    if (!nodes) return;
    setOpen((o) => (o.size ? o : new Set(nodes.flatMap((n) => [n.id, ...n.children.map((c) => c.id)]))));
  }, [nodes]);

  useEffect(() => setOverride((o) => (o.size ? new Map() : o)), [nodes]);
  const isHidden = useCallback((n: LayerNode) => override.get(n.id) ?? !!n.hidden, [override]);
  const search = useMemo(() => {
    if (!nodes) return null;
    if (hiddenOnly) return searchTree(nodes, query, isHidden);
    return searchTree(nodes, query);
  }, [nodes, query, hiddenOnly, isHidden]);
  const rows = useMemo(() => (nodes ? flatten(nodes, open, search ?? undefined) : []), [nodes, open, search]);
  const reach = useMemo(() => (nodes && primary ? matchingCount(nodes, primary, { truncated }) : null), [nodes, primary, truncated]);
  const likeThis = reach && reach.isComponent && reach.onScreen > 1 ? reach.onScreen : null;
  // "M across the app": the component's uses (`GET /api/usages`), asked once per component.
  const [across, setAcross] = useState<{ name: string; n: number } | null>(null);
  const reachName = reach?.isComponent ? reach.name : null;
  useEffect(() => {
    if (!reachName || !getUses) return setAcross(null);
    let live = true;
    getUses(reachName).then(
      (n) => live && setAcross({ name: reachName, n }),
      () => live && setAcross(null),
    );
    return () => {
      live = false;
    };
  }, [reachName, getUses]);
  const acrossApp = across && across.name === reachName && across.n > (reach?.onScreen ?? 0) ? across.n : null;
  const selectMatching = () => {
    // Pressed again on its own result, it reaches every instance of the component.
    bridge?.post({ type: "inspa:select-matching", version: PROTOCOL_VERSION, scope: matchScope });
    setMatchScope((m) => (m === "line" ? "component" : "line"));
  };

  const stop = rows.find((r) => r.node.id === active)?.node.id ?? rows.find((r) => r.node.id === primary)?.node.id ?? rows[0]?.node.id;

  const elementOf = useCallback(
    (id: string): ElementRef | null => {
      if (!nodes || !link) return null;
      const r = refOfNode(nodes, id);
      return r ? link.resolve(frameId, r.src, r.nth) : null;
    },
    [nodes, link, frameId],
  );

  const select = (id: string, add: boolean) => {
    const el = elementOf(id);
    if (el && link) link.store.getState().select(el, add);
    // Without the element's box yet, the frame selects it itself (the overlay's own select).
    else bridge?.post({ type: "inspa:select-node", version: PROTOCOL_VERSION, id, toggle: add || undefined });
  };
  // Set on the next frame: React's pointerenter comes with the native pointerover, before the canvas hears its own
  // pointerleave (which clears the hover), so a hover set at once would be cleared straight after.
  const hoverRaf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(hoverRaf.current), []);
  const hover = (id: string | null) => {
    if (!link) return;
    cancelAnimationFrame(hoverRaf.current);
    hoverRaf.current = requestAnimationFrame(() => {
      const el = id ? elementOf(id) : null;
      const cur = link.store.getState().hover;
      if ((el && cur && sameElement(cur, el)) || (!el && !cur)) return;
      link.store.getState().setHover(el);
    });
  };
  const toggleHidden = (n: LayerNode) => {
    if (!writeStyle) return;
    const hide = !isHidden(n);
    const undo = () =>
      setOverride((o) => {
        const m = new Map(o);
        m.delete(n.id);
        return m;
      });
    setOverride((o) => new Map(o).set(n.id, hide));
    writeStyle({ src: n.src, changes: [{ prop: "display", value: hide ? "none" : "revert", from: hide ? "block" : "none" }] }).then(
      (ok) => {
        if (ok === false) {
          undo();
          setNote("This element's style can't be changed from here.");
        }
      },
      (e: unknown) => {
        undo();
        setNote(e instanceof Error ? e.message : "Couldn't change it");
      },
    );
  };
  const move = (req: MoveRequest | null) => {
    setNote(null);
    if (!req || !moveElement) return;
    if (req.list) {
      setNote("This row comes from a list (.map), so moving it would move every item. Reorder the data instead.");
      return;
    }
    moveElement({ src: req.src, target: req.target, where: req.where }).then(
      () => bridge?.post({ type: "inspa:get-tree", version: PROTOCOL_VERSION }),
      (e: unknown) => setNote(e instanceof Error ? e.message : "Couldn't move it"),
    );
  };
  const endDrag = () => {
    setDrag(null);
    setDrop(null);
  };
  const toggle = (id: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // A row's own short menu (E12 SF-3): the row's verbs under their buttons' names and keys; its context is the node id.
  // Registered once; the items read the latest state through a ref.
  const rowItems = (id: string) => {
    const n = rows.find((r) => r.node.id === id)?.node;
    if (!n) return [];
    const canMove = !!nodes && !!moveElement && !search;
    return layerRowItems({
      select: () => select(id, false),
      addToSelection: selectedIds.includes(id) ? undefined : () => select(id, true),
      selectLikeThis: id === primary && likeThis !== null ? selectMatching : undefined,
      toggleHidden: writeStyle ? () => toggleHidden(n) : undefined,
      hidden: isHidden(n),
      moveUp: canMove ? () => move(stepRequest(nodes!, id, -1)) : undefined,
      moveDown: canMove ? () => move(stepRequest(nodes!, id, 1)) : undefined,
    });
  };
  const rowItemsRef = useRef(rowItems);
  rowItemsRef.current = rowItems;
  useEffect(() => registerMenu("layers-row", (id) => rowItemsRef.current(String(id))), []);
  const rowMenu = (id: string, x: number, y: number) => openMenu("layers-row", x, y, id);

  const focusRow = (i: number) => {
    const items = list.current?.querySelectorAll<HTMLElement>("[role=treeitem]");
    items?.[Math.max(0, Math.min(i, items.length - 1))]?.focus();
  };

  const onTreeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = rows.findIndex((r) => r.node.id === stop);
    const row = rows[at];
    if (nodes && moveElement && !search && e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && row) {
      e.preventDefault();
      move(stepRequest(nodes, row.node.id, e.key === "ArrowUp" ? -1 : 1));
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        focusRow(at + 1);
        break;
      case "ArrowUp":
        focusRow(at - 1);
        break;
      case "Home":
        focusRow(0);
        break;
      case "End":
        focusRow(rows.length - 1);
        break;
      case "ArrowRight":
        if (row?.parent && !row.open && !search) toggle(row.node.id);
        else if (row?.open) focusRow(at + 1);
        break;
      case "ArrowLeft":
        if (row?.open && !search) toggle(row.node.id);
        else if (row?.parentId) focusRow(rows.findIndex((r) => r.node.id === row.parentId));
        break;
      case "Enter":
      case " ":
        if (row) select(row.node.id, e.shiftKey);
        break;
      case "ContextMenu":
      case "F10": {
        // The keyboard's way to the row's menu (the menu key, or Shift+F10), at the row's corner.
        if (e.key === "F10" && !e.shiftKey) return;
        const el = list.current?.querySelector<HTMLElement>(`[role=treeitem][data-node-id="${CSS.escape(row?.node.id ?? "")}"]`);
        const r = el?.getBoundingClientRect();
        if (!row || !r || !rowMenu(row.node.id, r.left + 16, r.bottom)) return;
        break;
      }
      default:
        return;
    }
    // Taken here, so the canvas's own keys (arrows, Space to pan) leave it alone.
    e.preventDefault();
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && rows.length) {
      e.preventDefault();
      focusRow(0);
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
    }
  };

  return (
    <>
      <label className="v-search">
        <SearchGlyph />
        <input
          type="text"
          value={query}
          placeholder="Find a layer"
          aria-label="Find a layer"
          aria-controls={`${uid}-tree`}
          autoComplete="off"
          spellCheck={false}
          data-testid="layers-search"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKey}
        />
      </label>
      <div className="v-filters" role="group" aria-label="Show">
        <button type="button" className="v-filter" aria-pressed={hiddenOnly} data-testid="layers-hidden-only" onClick={() => setHiddenOnly((v) => !v)}>
          Hidden only
        </button>
      </div>
      {note && (
        <div className="v-pstate" role="status" data-testid="layers-note">
          <span>{note}</span>
        </div>
      )}
      {tree.status === "loading" ? (
        <div className="v-list" aria-busy="true" aria-label={title} id={`${uid}-tree`} data-testid="layers-loading">
          {SKELETON.map((w, i) => (
            <div key={i} className="v-li v-li--skel" aria-hidden="true" style={{ ["--v-depth" as string]: i % 3 }}>
              <span className="v-skel" style={{ ["--v-w" as string]: w }} />
            </div>
          ))}
        </div>
      ) : tree.status === "error" ? (
        <div className="v-list" id={`${uid}-tree`}>
          <div className="v-pstate v-pstate--err" role="alert" data-testid="layers-error">
            <b>This screen didn't send its layers</b>
            <code>No answer from the page in {TREE_TIMEOUT_MS / 1000} s</code>
            <button type="button" className="v-tb v-tb--fill" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </div>
        </div>
      ) : !rows.length ? (
        <div className="v-list" id={`${uid}-tree`}>
          <div className="v-pstate" data-testid="layers-none">
            <b>{query.trim() ? `No layers match "${query.trim()}"` : hiddenOnly ? "No hidden layers on this screen" : "Nothing on this screen yet"}</b>
          </div>
        </div>
      ) : (
        <div
          ref={list}
          className="v-list v-tree"
          role="tree"
          aria-label={title}
          aria-multiselectable="true"
          id={`${uid}-tree`}
          data-testid="layers-tree"
          onKeyDown={onTreeKey}
          onPointerLeave={() => hover(null)}
        >
          <GlideHover rows="[role=treeitem]" />
          {rows.map((r) => (
            <LayerItem
              key={r.node.id}
              row={r}
              query={query}
              selected={selectedIds.includes(r.node.id)}
              likeThis={r.node.id === primary ? likeThis : null}
              acrossApp={r.node.id === primary ? acrossApp : null}
              hidden={isHidden(r.node)}
              canHide={!!writeStyle}
              onToggleHidden={() => toggleHidden(r.node)}
              onMatching={selectMatching}
              drop={drop?.id === r.node.id ? drop.where : null}
              draggable={!!moveElement && !search}
              onDragStart={() => setDrag(r.node.id)}
              onDragOver={(where) => {
                if (!nodes || !drag) return false;
                const ok = !!moveRequest(nodes, drag, r.node.id, where);
                setDrop(ok ? { id: r.node.id, where } : null);
                return ok;
              }}
              onDrop={() => {
                const at = drop;
                const from = drag;
                endDrag();
                if (nodes && from && at && at.id === r.node.id) move(moveRequest(nodes, from, r.node.id, at.where));
              }}
              onDragEnd={endDrag}
              tabStop={r.node.id === stop}
              onFocus={() => setActive(r.node.id)}
              onHover={() => hover(r.node.id)}
              onSelect={(e) => select(r.node.id, e.shiftKey)}
              onToggle={() => toggle(r.node.id)}
              onMenu={(e) => {
                if (rowMenu(r.node.id, e.clientX, e.clientY)) e.preventDefault();
              }}
              searching={!!search}
            />
          ))}
        </div>
      )}
    </>
  );
}

function Marked({ text, query, on }: { text: string; query: string; on: boolean }) {
  if (!on) return <>{text}</>;
  return <>{markParts(text, query).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}

function LayerItem({
  row,
  query,
  selected,
  likeThis,
  acrossApp,
  hidden,
  canHide,
  onToggleHidden,
  onMatching,
  drop,
  draggable,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  tabStop,
  searching,
  onFocus,
  onHover,
  onSelect,
  onToggle,
  onMenu,
}: {
  row: LayerRow;
  query: string;
  selected: boolean;
  likeThis: number | null;
  acrossApp: number | null;
  hidden: boolean;
  canHide: boolean;
  onToggleHidden: () => void;
  onMatching: () => void;
  drop: "before" | "after" | null;
  draggable: boolean;
  onDragStart: () => void;
  /** Over this row, on its upper (before) or lower (after) half: whether a drop lands here. */
  onDragOver: (where: "before" | "after") => boolean;
  onDrop: () => void;
  onDragEnd: () => void;
  tabStop: boolean;
  searching: boolean;
  onFocus: () => void;
  onHover: () => void;
  onSelect: (e: MouseEvent) => void;
  onToggle: () => void;
  onMenu: (e: MouseEvent) => void;
}) {
  const n = row.node;
  const comp = n.kind === "component";
  const text = rowText(n);
  const name = rowName(n);
  return (
    <div
      role="treeitem"
      className={`v-li${selected ? " v-li--sel" : ""}${hidden ? " ed-layer--hidden" : ""}`}
      draggable={draggable}
      data-drop={drop ?? undefined}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", n.label);
        onDragStart();
      }}
      onDragOver={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        if (onDragOver(e.clientY < r.top + r.height / 2 ? "before" : "after")) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        } else e.dataTransfer.dropEffect = "none";
      }}
      onDrop={(e) => {
        e.preventDefault();
        onDrop();
      }}
      onDragEnd={onDragEnd}
      aria-level={row.depth + 1}
      aria-expanded={row.parent ? row.open : undefined}
      aria-selected={selected}
      tabIndex={tabStop ? 0 : -1}
      title={n.label}
      data-testid="layers-row"
      data-node-id={n.id}
      data-kind={n.kind}
      data-hit={row.hit ? "" : undefined}
      style={{ ["--v-depth" as string]: row.depth }}
      onFocus={onFocus}
      onPointerEnter={onHover}
      onClick={onSelect}
      onContextMenu={onMenu}
    >
      {row.parent ? (
        <button
          type="button"
          className="v-tw"
          tabIndex={-1}
          aria-hidden="true"
          disabled={searching}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        >
          {row.open ? "▾" : "▸"}
        </button>
      ) : (
        <span className="v-tw" aria-hidden="true" />
      )}
      {text && !comp ? (
        <span className="q ed-pan-name">
          <Marked text={text} query={query} on={row.hit} />
        </span>
      ) : (
        <>
          <span className={comp ? "v-kind v-kind--comp" : "v-kind"} aria-hidden="true" />
          <span className="ed-pan-name">
            <Marked text={name} query={query} on={row.hit} />
          </span>
          {text && likeThis === null && (
            <span className="r">
              <Marked text={text} query={query} on={row.hit} />
            </span>
          )}
        </>
      )}
      {likeThis !== null && (
        <button
          type="button"
          className="r ed-layer-like"
          data-testid="layers-like-this"
          tabIndex={-1}
          title="Select them all"
          onClick={(e) => {
            e.stopPropagation();
            onMatching();
          }}
        >
          {acrossApp !== null ? `${likeThis} here, ${acrossApp} across the app` : `${likeThis} like this`}
        </button>
      )}
      {canHide && (
        <button
          type="button"
          className={`ed-layer-eye${hidden ? " ed-layer-eye--on" : ""}`}
          aria-label={`${hidden ? "Show" : "Hide"} ${name}`}
          aria-pressed={hidden}
          title={hidden ? "Show this element again" : "Hide this element (display: none)"}
          tabIndex={-1}
          draggable={false}
          data-testid="layers-eye"
          onClick={(e) => {
            e.stopPropagation();
            onToggleHidden();
          }}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
            <circle cx="8" cy="8" r="1.8" />
            {hidden && <path d="M2.5 13.5l11-11" />}
          </svg>
        </button>
      )}
    </div>
  );
}

const GLIDE = springLinear(springs.glide);

/**
 * V3-06 MO-LS-6, MO-LS-7: the tree folds like liquid. After every render each row's layout top is compared with the
 * last one: a row that moved FLIPs from where it was on the glide spring (rows below a fold slide up, below an unfold
 * slide down), and a row that just appeared fades in from 6 px above. Compositor only (transform, opacity); nothing
 * under reduced motion.
 */
function useRowFlip(list: RefObject<HTMLElement | null>): void {
  const last = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) {
      last.current = new Map();
      return;
    }
    const now = new Map<string, number>();
    const animate = last.current.size > 0 && !prefersReducedMotion();
    for (const r of el.querySelectorAll<HTMLElement>("[role=treeitem]")) {
      const id = r.dataset.nodeId;
      if (!id) continue;
      const top = r.offsetTop;
      now.set(id, top);
      if (!animate || typeof r.animate !== "function") continue;
      const was = last.current.get(id);
      if (was === undefined)
        r.animate(
          [
            { opacity: 0, transform: "translateY(-6px)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: dur.glide, easing: GLIDE },
        );
      else if (was !== top) r.animate([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], { duration: dur.glide, easing: GLIDE });
    }
    last.current = now;
  });
}
