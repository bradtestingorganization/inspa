import { type MutableRefObject, useEffect, useState } from "react";
import { addStyle, designPrompt, designSelection, groupKey, type PendingGroup } from "../design.js";
import type { AppCommandContext } from "../palette/index.js";
import { alsoTarget, editTarget, type LayerNode, type Selection, type StressMode } from "../protocol.js";
import { recordRecent } from "../recentTokensModel.js";
import { stressTextOn } from "../StressTest.js";
import { tidyChanges, tidyItems, tidyLead, tidyPlan } from "../tidyModel.js";
import type { Token } from "../tokens.js";
import type { ShortcutHandlers } from "./dispatch.js";
import type { RunEdit } from "./types.js";

/**
 * Tidy up (#492): the multi-selected siblings' uneven margins become one gap token on their
 * parent, as one step through the Inspector's Apply path (one designPrompt, one History step).
 */
export function useTidy({
  multiOn,
  multi,
  inspectorTokens,
  selectedNodes,
  layerTree,
  computed,
  selectedKeys,
  pending,
  stressRef,
  runEdit,
  sessionId,
}: {
  multiOn: boolean;
  multi: Selection[];
  inspectorTokens: () => Promise<{ tokens: Token[] }>;
  /** Node ids of the multi-selection, for the Layers tree. */
  selectedNodes: string[];
  layerTree: { nodes: LayerNode[]; truncated: boolean } | null;
  /** Computed styles from the overlay, by `groupKey`. */
  computed: Record<string, Record<string, string>>;
  /** The selected elements' `groupKey`s, joined: a token pick belongs to the selection it was made on. */
  selectedKeys: string;
  /** An edit is running. */
  pending: boolean;
  stressRef: MutableRefObject<StressMode[]>;
  runEdit: RunEdit;
  sessionId: string | null;
}) {
  const [tidyTokens, setTidyTokens] = useState<Token[] | null>(null);
  const [tidyPick, setTidyPick] = useState<{ sel: string; token: string } | null>(null);
  useEffect(() => {
    if (!multiOn) return;
    let live = true;
    inspectorTokens().then(
      (r) => live && setTidyTokens(r.tokens),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [multiOn, inspectorTokens]);
  const tidyIn = multiOn ? tidyItems(multi, selectedNodes, layerTree?.nodes ?? null, computed) : null;
  const tidy = tidyIn && tidyTokens ? tidyPlan(tidyIn.items, tidyTokens) : null;
  const tidyOk = tidy && !("reason" in tidy) ? tidy : null;
  const tidyReason = !multiOn ? "Shift-click 2 or more siblings to tidy them up" : !tidy ? "Reading the selection's styles…" : "reason" in tidy ? tidy.reason : null;
  const tidyToken = tidyOk && tidyPick?.sel === selectedKeys && tidyOk.tokens.some((t) => t.name === tidyPick.token) ? tidyPick.token : (tidyOk?.token ?? "");
  const tidyUp = async (): Promise<boolean> => {
    if (!tidyOk || !tidyIn?.parent || pending || stressTextOn(stressRef.current)) return false;
    const parentNode = tidyIn.parent;
    const ch = tidyChanges(tidyOk, tidyIn.items, tidyToken);
    let groups: PendingGroup[] = addStyle([], { src: parentNode.src, ...(parentNode.usage ? { usage: parentNode.usage } : {}), component: parentNode.component, tag: parentNode.tag }, ch.parent);
    for (const { key, change } of ch.items) {
      const el = multi.find((m) => groupKey(m) === key);
      if (el) groups = addStyle(groups, el, [change]);
    }
    const sel = designSelection(groups, null);
    if (!sel) return false;
    const others = groups.filter((g) => g.key !== groupKey(sel)).map(alsoTarget);
    const target = { ...editTarget(sel, "instance"), ...(others.length ? { also: others } : {}) };
    // #1754: the parent is not the selection; its places go with the tokens the page proved them with in the
    // layers tree it came from (the server takes them out of the body and holds the locations to them).
    const proof = { ...(target as { tokens?: Record<string, string> }).tokens, ...parentNode.tokens };
    const editSel = Object.keys(proof).length ? { ...target, tokens: proof } : target;
    const ok = await runEdit(editSel, designPrompt(groups, { lead: tidyLead(tidyOk, tidyToken, tidyIn.items.length) }));
    if (ok) recordRecent(sessionId, groups.flatMap((g) => g.changes));
    return ok;
  };
  const shortcuts = {
    "tidy-up": () => {
      if (!tidyOk || pending) return false;
      void tidyUp();
      return true;
    },
  } satisfies ShortcutHandlers;
  const commands = {
    canTidy: !!tidyOk,
    tidyReason,
    tidy: () => void tidyUp(),
  } satisfies Partial<AppCommandContext>;
  return { tidyOk, tidyIn, tidyToken, setTidyPick, tidyUp, shortcuts, commands };
}
