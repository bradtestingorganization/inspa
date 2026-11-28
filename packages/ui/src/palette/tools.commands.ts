/**
 * Adapters from the palette context to the per-tool command builders that already live next to
 * their tool (`commands.ts`, `StressTest.tsx`, `RevertElement.tsx`). A NEW tool should put its
 * builder in its own `<tool>.commands.ts` here instead (see https://inspa.app/docs/ui-architecture.html).
 */
import { type Command, contrastMatrixCommand, createComponentCommand, exportImageCommands, mockOverlayCommand, replaceImageCommand, replaceTextCommand, swapCommand } from "../commands.js";
import type { StressMode } from "../protocol.js";
import { stressCommands } from "../StressTest.js";

export const replaceTextCommands = (ctx: { canReplaceText: boolean; openReplaceText: () => void }): Command[] => [
  replaceTextCommand({ enabled: ctx.canReplaceText, open: ctx.openReplaceText }),
];

export const contrastCommands = (ctx: { openContrast: () => void }): Command[] => [contrastMatrixCommand({ enabled: true, open: ctx.openContrast })];

export const stressTestCommands = (ctx: { hasApp: boolean; stressModes: readonly StressMode[]; toggleStress: (m: StressMode) => void }): Command[] =>
  stressCommands({ enabled: ctx.hasApp, modes: ctx.stressModes, toggle: ctx.toggleStress });

export const swapCommands = (ctx: { canSwap: boolean; openSwap: () => void }): Command[] => [swapCommand({ enabled: ctx.canSwap, open: ctx.openSwap })];

export const replaceImageCommands = (ctx: { canReplaceImage: boolean; openReplaceImage: () => void }): Command[] => [
  replaceImageCommand({ enabled: ctx.canReplaceImage, open: ctx.openReplaceImage }),
];

/** "Reset to session start" (#470) is built by `useRevertElement`; App passes the ready command. */
export const revertCommands = (ctx: { revertCommand: Command }): Command[] => [ctx.revertCommand];

/** "Swap icon" (#473) is built by `useIconSwap`; App passes the ready command. */
export const iconSwapCommands = (ctx: { iconSwapCommand: Command }): Command[] => [ctx.iconSwapCommand];

export const exportCommands = (ctx: { canExport: boolean; hasSelection: boolean; openExport: (target: "selection" | "screen") => void }): Command[] =>
  exportImageCommands({ enabled: ctx.canExport, hasSelection: ctx.hasSelection, open: ctx.openExport });

export const mockOverlayCommands = (ctx: { mockOverlayOn: boolean; canMockOverlay: boolean; toggleMockOverlay: () => void }): Command[] => [
  mockOverlayCommand({ on: ctx.mockOverlayOn, enabled: ctx.canMockOverlay, toggle: ctx.toggleMockOverlay }),
];

export const createComponentCommands = (ctx: { createComponentLabel: string | null; canCreateComponent: boolean; openCreateComponent: () => void }): Command[] => [
  createComponentCommand({ label: ctx.createComponentLabel, enabled: ctx.canCreateComponent, open: ctx.openCreateComponent }),
];
