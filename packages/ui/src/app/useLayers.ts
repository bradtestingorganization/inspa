import { useCallback, useState } from "react";
import type { AppCommandContext } from "../palette/index.js";
import { type LayerNode, PROTOCOL_VERSION, type Selection, type UiToOverlayMessage } from "../protocol.js";
import type { LeftTab } from "../shell/LeftPanel.js";
import { useViewApi } from "../stores/viewStore.js";
import { TREE_NAV_DIRS, treeNavTarget, type TreeNavDir } from "../treeNav.js";
import type { MessageHandlers, ShortcutHandlers } from "./dispatch.js";

/**
 * Layers (#235): the overlay's page tree and the selection's node in it, Find layer (#350) and
 * walking the tree from the keyboard (#504).
 */
export function useLayers({
  send,
  selection,
  multi,
  showLeft,
  overlayUi,
  setStructureNote,
}: {
  send: (msg: UiToOverlayMessage) => void;
  selection: Selection | null;
  multi: Selection[];
  showLeft: (t: LeftTab) => void;
  /** The omnibar is open (`"palette"`): its Find lists the page's layers (#1357). */
  overlayUi: "palette" | "cheatsheet" | null;
  /** The short note over the canvas: says why a tree move went nowhere. */
  setStructureNote: (note: string | null) => void;
}) {
  // Layers (#235): the overlay's page tree and the selection's node in it.
  const [layerTree, setLayerTree] = useState<{ nodes: LayerNode[]; truncated: boolean } | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  /** Node ids of a multi-selection (#257), for the Layers panel. */
  const [selectedNodes, setSelectedNodes] = useState<string[]>([]);
  const selectNode = useCallback(
    (id: string, toggle?: boolean) =>
      send({ type: "inspa:select-node", version: PROTOCOL_VERSION, id, ...(toggle ? { toggle: true } : {}) }),
    [send],
  );
  // The hovered row goes in the view store (#15), read by whatever outlines it; nothing here renders again for it.
  const { setHover } = useViewApi().getState();
  const hoverNode = useCallback(
    (id: string | null) => {
      setHover(id);
      send({ type: "inspa:hover-node", version: PROTOCOL_VERSION, id });
    },
    [send, setHover],
  );

  // Find layer (#350): open the Layers tab and focus its filter.
  const [findRequest, setFindRequest] = useState(0);
  const findLayer = () => {
    showLeft("layers");
    setFindRequest((n) => n + 1);
  };
  // Tree navigation (#504): select the parent / first child / a sibling, as a Layers row click would.
  const canTreeNav = !!selection && multi.length < 2 && !!layerTree && !!selectedNode;
  const treeNav = (dir: TreeNavDir): boolean => {
    if (!canTreeNav) return false;
    const r = treeNavTarget(layerTree!.nodes, selectedNode, dir);
    if ("id" in r) {
      setStructureNote(null);
      selectNode(r.id);
    } else setStructureNote(r.hint);
    return true;
  };
  const onMessage = {
    "inspa:tree": (msg) => {
      if (Array.isArray(msg.nodes)) {
        setLayerTree({ nodes: msg.nodes, truncated: !!msg.truncated });
        setSelectedNode(typeof msg.selected === "string" ? msg.selected : null);
        setSelectedNodes(Array.isArray(msg.selectedIds) ? msg.selectedIds.filter((x) => typeof x === "string") : []);
      }
    },
  } satisfies MessageHandlers;
  const shortcuts = {
    "select-child": () => treeNav(TREE_NAV_DIRS["select-child"]),
    "select-parent": () => treeNav(TREE_NAV_DIRS["select-parent"]),
    "select-next": () => treeNav(TREE_NAV_DIRS["select-next"]),
    "select-prev": () => treeNav(TREE_NAV_DIRS["select-prev"]),
    "find-layer": () => {
      findLayer();
      return true;
    },
  } satisfies ShortcutHandlers;
  const commands = {
    findLayer,
    canTreeNav,
    treeNav: (dir) => void treeNav(dir),
    // Find (#1357): the page's layers, built only while the omnibar is open.
    findLayers: overlayUi === "palette" ? (layerTree?.nodes ?? null) : null,
    selectNode: (id) => selectNode(id),
  } satisfies Partial<AppCommandContext>;
  return { layerTree, selectedNode, setSelectedNode, selectedNodes, setSelectedNodes, selectNode, hoverNode, findRequest, onMessage, shortcuts, commands };
}
