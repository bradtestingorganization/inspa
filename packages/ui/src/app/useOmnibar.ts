import { type Dispatch, type SetStateAction, useMemo } from "react";
import type { ComponentView } from "../components.js";
import type { SessionInfo } from "../api.js";
import { type OmnibarAsk, type OmnibarLevel, targetChips } from "../palette/omnibar.js";
import { type LayerNode, type MultiEditSelection, shortLocation } from "../protocol.js";
import { crumbLabels } from "../shell/TopBar.js";
import { promptHistory, type ThreadSelection } from "../threadModel.js";
import { optionsFromPrompt } from "../variantsApi.js";
import { pageContent } from "../sessionPlan.js";
import { useDepthFlags } from "../modes/index.js";

/**
 * The omnibar (#1357, ui-revamp §11): the palette with the breadcrumb as chips. Asking goes
 * through `submitPrompt`, the composer's path, so it queues and shows in Changes the same way.
 */
export function useOmnibar({
  session,
  componentView,
  route,
  selectionLabel,
  target,
  multiOn,
  layerTree,
  multiBlocked,
  variantsRunning,
  stressText,
  pending,
  queueing,
  submitPrompt,
  setRightCollapsed,
  setPrompt,
  thread,
}: {
  session: SessionInfo | null;
  componentView: ComponentView | null;
  route: string | null;
  /** The breadcrumb's element label (`<Button>`, `3 elements`), when something is selected. */
  selectionLabel: string | undefined;
  /** The selection's edit target, or null. */
  target: MultiEditSelection | null;
  multiOn: boolean;
  layerTree: { nodes: LayerNode[]; truncated: boolean } | null;
  /** Why options can't be made for this multi-selection (#1368), or null. */
  multiBlocked: string | null;
  variantsRunning: boolean;
  stressText: boolean;
  /** An edit is running. */
  pending: boolean;
  /** …and the composer queues behind it (#733). */
  queueing: boolean;
  /** The composer's send path, for a prompt from the omnibar. */
  submitPrompt: (omni?: { text: string; count: number; screen?: ThreadSelection }) => Promise<void>;
  setRightCollapsed: (collapsed: boolean) => void;
  setPrompt: Dispatch<SetStateAction<string>>;
  thread: Parameters<typeof promptHistory>[0];
}) {
  // Simple hides file paths (#31): the element chip has no `Card.tsx:14`.
  const { filePaths } = useDepthFlags();
  const omniChips = targetChips({
    ...crumbLabels({ sessionName: session?.name ?? null, componentView: !!componentView, route, selectionLabel }),
    ...(target && !multiOn && filePaths ? { elementDetail: shortLocation(target.src) } : {}),
  });
  /**
   * A screen-level prompt (the element chip removed, or nothing selected) is an edit on the page
   * itself ({@link screenSelection}): its content in the layout's `<main>`, else its outermost layer.
   */
  // Walked once per tree, not on every render (each key typed in the composer renders App).
  const screenTarget = useMemo<ThreadSelection | null>(() => (componentView || !layerTree?.nodes.length ? null : screenSelection(layerTree.nodes)), [componentView, layerTree]);
  /** How many options an omnibar ask means: ⌘↵ says so; otherwise the text can ("3 options"), as in the composer. */
  const omniCount = (level: OmnibarLevel, text: string, options: number) =>
    options > 1 ? options : level === "element" && !multiBlocked ? (optionsFromPrompt(text) ?? 1) : 1;
  const omniBlocked = (level: OmnibarLevel, count: number): string | null => {
    if (level === "session") return "Not available for the whole session yet";
    if (level === "element" ? !target : !screenTarget) return level === "element" || componentView ? "Select an element first" : "The page is still loading";
    if (count > 1 && level === "element" && multiBlocked) return multiBlocked;
    if (count > 1 && level !== "element") return "Options need one selected element";
    if (variantsRunning) return "Options are being created";
    if (stressText) return "Turn off the stress test text first";
    if (pending && !(queueing && count === 1)) return "Wait for the running change to finish";
    return null;
  };
  const askFromOmnibar = (ask: OmnibarAsk) => {
    const count = omniCount(ask.level, ask.text, ask.options);
    // The text asks for something that can't run now ("3 options" while a change runs): it waits in the composer.
    if (omniBlocked(ask.level, count)) {
      setRightCollapsed(false);
      return setPrompt((p) => (p === "" ? ask.text : p));
    }
    // No panel opens by itself (§11.4): the live mark and the spark on the canvas say it is running.
    void submitPrompt({ text: ask.text, count, ...(ask.level === "screen" && screenTarget ? { screen: screenTarget } : {}) });
  };
  const recentPrompts = promptHistory(thread).reverse();
  return { omniChips, omniBlocked, askFromOmnibar, recentPrompts };
}

/**
 * What a screen-level prompt in the editor is sent on. A page in a layout (`<AppShell>` around a `<main>`): the page's
 * own content in that `<main>`, at its call site, as the canvas's session prompt finds it; editing the layout's
 * outermost layer changed the shell every page shares (its sidebar, say) instead of this page. A page with no `<main>`:
 * its outermost layer, at its definition. Either way with the page's proof of its places (#1754, `tokens`), which a
 * project without the build plugin needs: the layer is not the selection, so its token is not one the editor holds.
 */
export function screenSelection(nodes: readonly LayerNode[]): ThreadSelection {
  const content = pageContent(nodes);
  const layer = content ?? nodes[0]!;
  const proof = layer.tokens && Object.keys(layer.tokens).length ? { tokens: { ...layer.tokens } } : {};
  const component = layer.component || layer.tag;
  const sel: ThreadSelection =
    content && layer.usage
      ? { src: layer.usage, component, usage: layer.usage, scope: "instance", definition: layer.src }
      : { src: layer.src, component, ...(layer.usage ? { usage: layer.usage, scope: "component" as const } : {}) };
  return { ...sel, ...proof } as ThreadSelection;
}
