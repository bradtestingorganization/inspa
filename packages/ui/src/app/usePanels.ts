import { useState } from "react";
import type { AppCommandContext } from "../palette/index.js";
import { LEFT_TABS, type LeftTab } from "../shell/LeftPanel.js";
import { RIGHT_TABS, type RightTab } from "../shell/RightPanel.js";
import { PANEL_LEFT, PANEL_RIGHT } from "../Workspace.js";

/** Workspace layout (#209): the side panels, their tabs and widths. */
export function usePanels() {
  const [leftTab, setLeftTab] = useState<LeftTab>("layers");
  // Ink v8: the right panel opens on Design, as in the canvas prototype.
  const [rightTab, setRightTab] = useState<RightTab>("inspector");
  const [leftWidth, setLeftWidth] = useState(PANEL_LEFT);
  const [rightWidth, setRightWidth] = useState(PANEL_RIGHT);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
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
