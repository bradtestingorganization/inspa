import { type Dispatch, type MutableRefObject, type SetStateAction, useState } from "react";
import { addStyle, changeKey, groupKey, type PendingGroup, removeStyle } from "../design.js";
import type { AppCommandContext } from "../palette/index.js";
import { chipLabel, editTarget, type ForcedState, type Selection } from "../protocol.js";
import type { RightTab } from "../shell/RightPanel.js";
import { copyStyle, pasteChange, pastePlan, withSuggestion, type PasteItem, type StyleClip } from "../styleClipboard.js";
import type { Token } from "../tokens.js";
import type { ShortcutHandlers } from "./dispatch.js";

/**
 * Copy / paste style (#306): an in-memory clipboard of the inspector's fields with their token
 * names; a paste becomes pending inspector changes, one checklist row per field.
 */
export function useStyleClipboard({
  selection,
  multi,
  multiOn,
  computed,
  pending,
  pendingDesign,
  pendingDesignRef,
  setPendingDesign,
  setInspectorOwned,
  editState,
  inspectorTokens,
  showRight,
}: {
  selection: Selection | null;
  multi: Selection[];
  multiOn: boolean;
  /** Computed styles from the overlay, by `groupKey`. */
  computed: Record<string, Record<string, string>>;
  /** An edit is running. */
  pending: boolean;
  /** The design changes not yet in the code, and the same list as it is right now (between renders). */
  pendingDesign: PendingGroup[];
  pendingDesignRef: MutableRefObject<PendingGroup[]>;
  setPendingDesign: Dispatch<SetStateAction<PendingGroup[]>>;
  /** `groupKey|prop` of the pending changes the inspector previews. */
  setInspectorOwned: Dispatch<SetStateAction<string[]>>;
  /** The forced state the Inspector's edits go to (#265), or null. */
  editState: ForcedState | null;
  inspectorTokens: () => Promise<{ tokens: Token[] }>;
  showRight: (t: RightTab) => void;
}) {
  const [styleClip, setStyleClip] = useState<StyleClip | null>(null);
  const [paste, setPaste] = useState<{ source: string; keys: string[]; els: Selection[]; targets: string[]; items: PasteItem[]; empty: boolean } | null>(null);
  const [clipNote, setClipNote] = useState<string | null>(null);
  const clipTokens = () => inspectorTokens().then((r) => r.tokens, () => [] as Token[]);
  const selectedEls = multiOn ? multi : selection ? [selection] : [];
  const selectedKeys = selectedEls.map((el) => groupKey(el)).join(",");
  // The paste checklist belongs to the selection it was made on.
  const pasteNow = paste && paste.keys.join(",") === selectedKeys ? paste : null;
  /**
   * `<Component> file:line` of the element itself: the call site for an instance of a
   * composite (what the Inspector header shows), so two instances of one component differ.
   */
  const siteLabel = (el: Selection): string => chipLabel(editTarget(el, "instance"));
  const copyStyleNow = (): boolean => {
    if (!selection) return false;
    const style = computed[groupKey(selection)];
    if (!style) {
      setClipNote("Still reading this element's styles; try again in a moment.");
      return true;
    }
    const sel = selection;
    void clipTokens().then((tokens) => {
      setStyleClip(copyStyle(style, tokens, { component: sel.component, label: siteLabel(sel) }));
      setClipNote(null);
    });
    return true;
  };
  /** Add or drop one checklist row's change on the elements it targets. */
  const pasteRow = (groups: PendingGroup[], els: readonly Selection[], item: PasteItem, on: boolean): PendingGroup[] => {
    const st = editState;
    const raw = pasteChange(item);
    const change = st ? { ...raw, state: st } : raw;
    const keys = item.targets.map((i) => `${groupKey(els[i]!)}|${changeKey({ prop: item.prop, state: st })}`);
    setInspectorOwned((o) => (on ? [...o, ...keys.filter((k) => !o.includes(k))] : o.filter((k) => !keys.includes(k))));
    return item.targets.reduce((acc, i) => (on ? addStyle(acc, els[i]!, [change]) : removeStyle(acc, els[i]!, item.prop, st)), groups);
  };
  const pasteStyleNow = (): boolean => {
    if (!styleClip || !selection || pending) return false;
    const clip = styleClip;
    const els = selectedEls;
    const styles = els.map((el) => computed[groupKey(el)]);
    void clipTokens().then((tokens) => {
      const items = pastePlan(clip, styles, tokens);
      let next = pendingDesignRef.current;
      for (const it of items) if (it.checked) next = pasteRow(next, els, it, true);
      pendingDesignRef.current = next;
      setPendingDesign(next);
      setPaste({
        source: clip.sourceLabel,
        keys: els.map((el) => groupKey(el)),
        els,
        targets: els.map((el) => siteLabel(el)),
        items,
        empty: !items.length,
      });
      setClipNote(null);
      showRight("inspector");
    });
    return true;
  };
  const isPasteChecked = (item: PasteItem): boolean => {
    if (!pasteNow) return false;
    const el = pasteNow.els[item.targets[0]!];
    if (!el) return false;
    const want = pasteChange(item).value;
    return !!pendingDesign.find((g) => g.key === groupKey(el))?.changes.some((c) => c.prop === item.prop && (c.state ?? null) === editState && c.value === want);
  };
  const togglePaste = (prop: string) => {
    const item = pasteNow?.items.find((i) => i.prop === prop);
    if (!pasteNow || !item) return;
    const next = pasteRow(pendingDesignRef.current, pasteNow.els, item, !isPasteChecked(item));
    pendingDesignRef.current = next;
    setPendingDesign(next);
  };
  const pasteSuggestion = (prop: string) => {
    const item = pasteNow?.items.find((i) => i.prop === prop);
    if (!pasteNow || !item?.offSystem?.suggestion) return;
    const better = withSuggestion(item);
    const next = pasteRow(pendingDesignRef.current, pasteNow.els, better, true);
    pendingDesignRef.current = next;
    setPendingDesign(next);
    setPaste({ ...pasteNow, items: pasteNow.items.map((i) => (i.prop === prop ? better : i)) });
  };
  const shortcuts = {
    "copy-style": () => {
      return copyStyleNow();
    },
    "paste-style": () => {
      return pasteStyleNow();
    },
  } satisfies ShortcutHandlers;
  const commands = {
    copyStyle: () => void copyStyleNow(),
    styleClipSource: styleClip ? styleClip.source : null,
    pasteStyle: () => void pasteStyleNow(),
  } satisfies Partial<AppCommandContext>;
  return {
    styleClip, setPaste, clipNote, selectedKeys, pasteNow, siteLabel, copyStyleNow, pasteStyleNow, isPasteChecked, togglePaste, pasteSuggestion,
    shortcuts, commands,
  };
}
