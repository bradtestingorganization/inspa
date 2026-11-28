/**
 * Layers (#235): `inspa:get-tree` answers `inspa:tree` (../layers.ts) to the asking origin and
 * re-sends it after DOM changes; `inspa:select-node` selects a tree row's element and
 * `inspa:hover-node` outlines one like a hover.
 *
 * client.ts reads `idOf` for `inspa:select`'s `nodeId`, draws `hover` with the hover outline,
 * and calls `schedule` when the DOM or the selection changes.
 */
import { TREE_SETTLE_MS } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { MessageHandlers } from "../features.js";
import { buildLayerTree, layerIds } from "../layers.js";
import { PROTOCOL_VERSION, type TreeMessage } from "../protocol.js";

export type Layers = ReturnType<typeof installLayers>;

export function installLayers(ctx: OverlayContext) {
  const { doc, post, schedule, select, toggle } = ctx;
  // Layers (#235): node ids, who asked for the tree, and the row the UI is hovering.
  const layers = layerIds();
  let treeOrigin: string | null = null;
  let treeTimer: ReturnType<typeof setTimeout> | undefined;
  let treeHover: Element | null = null;

  /** Send `inspa:tree` to the origin that asked for it (#235). */
  function postTree() {
    if (treeTimer !== undefined) clearTimeout(treeTimer);
    treeTimer = undefined;
    if (!treeOrigin || !doc.body) return;
    const tree = buildLayerTree(doc.body, layers.idOf);
    layers.prune();
    const selected = ctx.selected;
    const extras = ctx.extras;
    const msg: TreeMessage = {
      type: "inspa:tree",
      version: PROTOCOL_VERSION,
      nodes: tree.nodes,
      selected: selected && selected.isConnected ? layers.idOf(selected) : null,
      ...(extras.length && selected ? { selectedIds: [...extras.map((el) => layers.idOf(el)), layers.idOf(selected)] } : {}),
      ...(tree.truncated ? { truncated: true } : {}),
    };
    post(msg, treeOrigin);
  }

  function scheduleTree() {
    if (!treeOrigin) return;
    if (treeTimer !== undefined) clearTimeout(treeTimer);
    treeTimer = setTimeout(postTree, TREE_SETTLE_MS);
  }

  /** `inspa:select-node` (#235): select a tree row's element, like a click on it (`toggle`: a shift-click, #257). */
  function selectNode(id: string, toggled = false) {
    const el = layers.find(id);
    if (!el) {
      postTree(); // the UI's tree is stale
      return;
    }
    try {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    } catch {
      // No layout (e.g. a test DOM): selecting still works.
    }
    treeHover = null;
    if (toggled) toggle(el);
    else select(el);
  }

  function hoverNode(id: string | null) {
    const el = id ? layers.find(id) : null;
    if (el === treeHover) return;
    treeHover = el;
    schedule();
  }

  const onMessage: MessageHandlers = {
    "inspa:get-tree": (_data, e) => {
      // The tree carries page text: only to a real origin, like inspect answers.
      if (typeof e.origin === "string" && /^https?:\/\/[^/]+$/.test(e.origin)) {
        treeOrigin = e.origin;
        postTree();
      }
    },
    "inspa:select-node": (data) => {
      if (typeof data.id === "string" && data.id && ctx.mode !== "comment") selectNode(data.id, data.toggle === true);
    },
    "inspa:hover-node": (data) => hoverNode(typeof data.id === "string" ? data.id : null),
  };

  return {
    onMessage,
    /** The tree id of an element (stays the same while its DOM node lives). */
    idOf: layers.idOf,
    /** The element whose tree row the UI is hovering, or null. */
    get hover(): Element | null {
      return treeHover;
    },
    /** The DOM or the selection changed: re-send the tree once things settle. */
    schedule: scheduleTree,
    dispose() {
      if (treeTimer !== undefined) clearTimeout(treeTimer);
    },
  };
}
