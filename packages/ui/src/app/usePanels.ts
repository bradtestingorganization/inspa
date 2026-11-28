import type { AppCommandContext } from "../palette/index.js";
import { LEFT_TABS, type LeftTab } from "../shell/LeftPanel.js";
import { RIGHT_TABS, type RightTab } from "../shell/RightPanel.js";
import { useViewApi } from "../stores/viewStore.js";

/**
 * Workspace layout (#209): the side panels' setters, kept in the editor's view store (#15). It subscribes to nothing:
 * LeftPanel and RightPanel read their own tab, width and collapsed state, so App does not render again when they change.
 */
export function usePanels() {
  // The setters never change, as useState's didn't.
  const { setLeftTab, setRightTab, setLeftWidth, setRightWidth, setLeftCollapsed, setRightCollapsed } = useViewApi().getState();
  const showLeft = (t: LeftTab) => {
    setLeftTab(t);
    setLeftCollapsed(false);
  };
  const showRight = (t: RightTab) => {
    setRightTab(t);
    setRightCollapsed(false);
  };
  const commands = {
    leftTabs: LEFT_TABS.map((t) => ({ id: t.id, label: t.label, show: () => showLeft(t.id) })),
    rightTabs: RIGHT_TABS.map((t) => ({ id: t.id, label: t.label, show: () => showRight(t.id) })),
  } satisfies Partial<AppCommandContext>;
  return { setLeftTab, setRightTab, setLeftWidth, setRightWidth, setLeftCollapsed, setRightCollapsed, showLeft, showRight, commands };
}
