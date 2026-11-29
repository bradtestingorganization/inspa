/**
 * The Layers panel (master doc › E08 Panels, PN-4; ⌘2, hidden in Simple by the rail's store): the selected screen's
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
 * TODO(#503): drag a row to reorder, through OV-8's reorder, once #503 is on main.
 * TODO(#504): lock on hover, through OV-11's lock, once #504 is on main.
 */
import "./layers.css";
import type { LayerNode } from "@inspa/protocol";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createBridge, frameOrigin, type Bridge } from "../overlay/bridge.js";
import { sameElement, type ElementRef } from "../overlay/selection.js";
import { useDoc, useView, useViewApi } from "../stores.js";
import { SearchGlyph } from "../panels/icons.js";
import { PanelHeader } from "../panels/PanelHeader.js";
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { matchingCount } from "./matchingCount.js";
import { onOverlayLink, overlayLink, type OverlayLink } from "./overlayLink.js";
import { flatten, markParts, nodeOfRef, pathTo, refOfNode, rowName, rowText, searchTree, type LayerRow } from "./tree.js";

/** How long the frame has to answer `inspa:get-tree` before the panel says it didn't. */
export const TREE_TIMEOUT_MS = 4000;
const SKELETON = ["52%", "40%", "60%", "46%", "36%"];

type TreeState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; nodes: LayerNode[]; truncated: boolean };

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
function iframeOf(id: string): HTMLIFrameElement | null {
  for (const f of document.querySelectorAll<HTMLElement>("[data-frame]")) if (f.dataset.frame === id) return f.querySelector("iframe");
  return null;
}

/** The live tree of frame `id` at `src`: asked on mount, on Try again, and again whenever the frame loads. */
function useFrameTree(id: string | null, src: string | null, attempt: number): { tree: TreeState; bridge: Bridge | null } {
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
  const uid = useId();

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
    el?.scrollIntoView?.({ block: "nearest" });
  }, [primary, open]);

  // First look: the top two levels open.
  useEffect(() => {
    if (!nodes) return;
    setOpen((o) => (o.size ? o : new Set(nodes.flatMap((n) => [n.id, ...n.children.map((c) => c.id)]))));
  }, [nodes]);

  const search = useMemo(() => (nodes ? searchTree(nodes, query) : null), [nodes, query]);
  const rows = useMemo(() => (nodes ? flatten(nodes, open, search ?? undefined) : []), [nodes, open, search]);
  const likeThis = useMemo(() => {
    const c = nodes && primary ? matchingCount(nodes, primary, { truncated }) : null;
    return c && c.isComponent && c.onScreen > 1 ? c.onScreen : null;
  }, [nodes, primary, truncated]);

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
  const toggle = (id: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const focusRow = (i: number) => {
    const items = list.current?.querySelectorAll<HTMLElement>("[role=treeitem]");
    items?.[Math.max(0, Math.min(i, items.length - 1))]?.focus();
  };

  const onTreeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = rows.findIndex((r) => r.node.id === stop);
    const row = rows[at];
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
            <b>{query.trim() ? `No layers match "${query.trim()}"` : "Nothing on this screen yet"}</b>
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
          {rows.map((r) => (
            <LayerItem
              key={r.node.id}
              row={r}
              query={query}
              selected={selectedIds.includes(r.node.id)}
              likeThis={r.node.id === primary ? likeThis : null}
              tabStop={r.node.id === stop}
              onFocus={() => setActive(r.node.id)}
              onHover={() => hover(r.node.id)}
              onSelect={(e) => select(r.node.id, e.shiftKey)}
              onToggle={() => toggle(r.node.id)}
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
  tabStop,
  searching,
  onFocus,
  onHover,
  onSelect,
  onToggle,
}: {
  row: LayerRow;
  query: string;
  selected: boolean;
  likeThis: number | null;
  tabStop: boolean;
  searching: boolean;
  onFocus: () => void;
  onHover: () => void;
  onSelect: (e: MouseEvent) => void;
  onToggle: () => void;
}) {
  const n = row.node;
  const comp = n.kind === "component";
  const text = rowText(n);
  const name = rowName(n);
  return (
    <div
      role="treeitem"
      className={`v-li${selected ? " v-li--sel" : ""}${n.hidden ? " ed-layer--hidden" : ""}`}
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
        <span className="r ed-layer-like" data-testid="layers-like-this">
          {likeThis} like this
        </span>
      )}
    </div>
  );
}
