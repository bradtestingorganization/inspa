/** "Show <tab>" commands for the left and right panels (#270). */
import type { Command } from "../commands.js";

export interface PanelTab {
  id: string;
  label: string;
  show: () => void;
}

export interface PanelCommandsCtx {
  leftTabs: readonly PanelTab[];
  rightTabs: readonly PanelTab[];
}

export function panelCommands(ctx: PanelCommandsCtx): Command[] {
  return [
    ...ctx.leftTabs.map((t) => ({ id: `tab-${t.id}`, title: `Show ${t.label}`, group: "Left panel", keywords: "tab panel sidebar", run: t.show })),
    ...ctx.rightTabs.map((t) => ({ id: `tab-${t.id}`, title: `Show ${t.label}`, group: "Right panel", keywords: "tab panel", run: t.show })),
  ];
}
