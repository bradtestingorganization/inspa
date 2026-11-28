/**
 * Find rows of the omnibar (#1357, ui-revamp §11.2): the page's layers and the design tokens.
 * Screens and components are Find rows too; they come from `navigation.commands.ts`.
 * Both lists are null while the omnibar is closed, so nothing is built until it opens.
 */
import type { Command } from "../commands.js";
import type { LayerNode } from "../protocol.js";
import type { Token } from "../tokens.js";

/** `InvoiceTable.tsx:12` from `src/billing/InvoiceTable.tsx:12:5`. */
function where(src: string): string {
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(src);
  return m ? `${m[1]!.split("/").pop()}:${m[2]}` : src;
}

export interface LayerCommandsCtx {
  /** The layers of the page on the canvas; null while the omnibar is closed or the tree hasn't arrived. */
  findLayers: readonly LayerNode[] | null;
  selectNode: (id: string) => void;
}

/** Most layers offered to the matcher; a page deeper than this is found through the Layers tab. */
export const MAX_FIND_LAYERS = 2000;
/** The longest text a component's row shows after its name. */
const MAX_CAPTION = 24;

export function layerCommands(ctx: LayerCommandsCtx): Command[] {
  const out: Command[] = [];
  const walk = (nodes: readonly LayerNode[]) => {
    for (const n of nodes) {
      if (out.length >= MAX_FIND_LAYERS) return;
      const at = where(n.usage ?? n.src);
      // An element's label carries its text (`th "Customer"`). A component's gets a short caption too
      // (`Button "New invoice"`), so a hit on the words shows them; a long run of text would only be noise.
      const caption = n.text && n.text.length <= MAX_CAPTION && !n.label.includes(n.text) ? ` "${n.text}"` : "";
      out.push({
        id: `layer-${n.id}`,
        title: `${n.label}${caption}`,
        group: "Layers",
        // Not the component an element sits in: typing its name finds the component's own layer, not every row inside it.
        keywords: `${n.tag} ${n.text ?? ""} ${at}`,
        section: "find",
        kind: "layer",
        detail: at,
        run: () => ctx.selectNode(n.id),
      });
      walk(n.children);
    }
  };
  walk(ctx.findLayers ?? []);
  return out;
}

export interface TokenCommandsCtx {
  /** The design tokens; null while the omnibar is closed or they haven't loaded. */
  findTokens: readonly Token[] | null;
  /** Show the token in the Tokens list. */
  showToken: (name: string) => void;
}

export function tokenCommands(ctx: TokenCommandsCtx): Command[] {
  return (ctx.findTokens ?? []).map((t) => ({
    id: `token-${t.name}`,
    title: t.name,
    group: "Tokens",
    keywords: `token ${t.value}`,
    section: "find" as const,
    kind: "token" as const,
    detail: t.value,
    run: () => ctx.showToken(t.name),
  }));
}
