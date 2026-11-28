import type { AppCommandContext } from "../palette/index.js";
import { LEFT_TABS, type LeftTab } from "../shell/LeftPanel.js";
import { RIGHT_TABS, type RightTab } from "../shell/RightPanel.js";
import { useView, useViewApi } from "../stores/viewStore.js";

/** Workspace layout (#209): the side panels, their tabs and widths, kept in the editor's view store (#15). */
export function usePanels() {
  const leftTab = useView((s) => s.leftTab);
  const rightTab = useView((s) => s.rightTab);
  const leftWidth = useView((s) => s.leftWidth);
  const rightWidth = useView((s) => s.rightWidth);
  const leftCollapsed = useView((s) => s.leftCollapsed);
  const rightCollapsed = useView((s) => s.rightCollapsed);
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
  return {
    leftTab, setLeftTab, rightTab, setRightTab, leftWidth, setLeftWidth, rightWidth, setRightWidth,
    leftCollapsed, setLeftCollapsed, rightCollapsed, setRightCollapsed, showLeft, showRight, commands,
  };
}
