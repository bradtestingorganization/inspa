/**
 * The command palette's registry (#527). Every palette command comes from a source in this
 * list: `(ctx) => Command[]`, defined in a `*.commands.ts` file next to this one. The palette
 * shows them in this order (ties in fuzzy matching keep it), so append new tools where they
 * belong. `AppCommandContext` is derived from the sources, so a new source's context fields
 * become required on the object App passes, and the type checker says what's missing.
 *
 * The palette is the omnibar (#1357): a command's `section` says where it lists it (Commands, Find,
 * or with the recent prompts). Its rows and highlight are in `omnibar.ts`, the six verbs in `verbs.ts`.
 */
import type { Command } from "../commands.js";
import { auditCommands, fitCompareCommands, viewportCommands, zoomCommands } from "./canvas.commands.js";
import { drawCommands } from "./draw.commands.js";
import { layerCommands, tokenCommands } from "./find.commands.js";
import { helpCommands } from "./help.commands.js";
import { historyCommands } from "./history.commands.js";
import { detachCommands } from "./detach.commands.js";
import { componentCommands, navRouteCommands } from "./navigation.commands.js";
import { panelCommands } from "./panels.commands.js";
import { promptCommands } from "./prompt.commands.js";
import { eyedropperCommands, selectCommands, structureCommands, styleCommands } from "./selection.commands.js";
import { handoffCommands, noteCommands } from "./session.commands.js";
import { settingsCommands } from "./settings.commands.js";
import {
  contrastCommands,
  createComponentCommands,
  exportCommands,
  iconSwapCommands,
  mockOverlayCommands,
  replaceImageCommands,
  replaceTextCommands,
  revertCommands,
  stressTestCommands,
  swapCommands,
} from "./tools.commands.js";
import { verbCommands } from "./verbs.commands.js";

export const COMMAND_SOURCES = [
  panelCommands,
  historyCommands,
  viewportCommands,
  auditCommands,
  replaceTextCommands,
  contrastCommands,
  stressTestCommands,
  swapCommands,
  detachCommands,
  replaceImageCommands,
  revertCommands,
  settingsCommands,
  iconSwapCommands,
  exportCommands,
  fitCompareCommands,
  mockOverlayCommands,
  zoomCommands,
  promptCommands,
  selectCommands,
  createComponentCommands,
  structureCommands,
  styleCommands,
  noteCommands,
  eyedropperCommands,
  drawCommands,
  handoffCommands,
  componentCommands,
  navRouteCommands,
  // The wheel's Check and Open, for the keyboard (#1360).
  verbCommands,
  helpCommands,
  // Find rows of the omnibar (#1357): the page's layers and the tokens, after everything else.
  layerCommands,
  tokenCommands,
] as const;

type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;

/** Everything the palette sources need, as one object App builds each render. */
export type AppCommandContext = UnionToIntersection<Parameters<(typeof COMMAND_SOURCES)[number]>[0]>;

/** Every palette command, in palette order. */
export function appCommands(ctx: AppCommandContext): Command[] {
  return COMMAND_SOURCES.flatMap((source) => (source as (c: AppCommandContext) => Command[])(ctx));
}
