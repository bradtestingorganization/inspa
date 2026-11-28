/**
 * The verbs as omnibar rows (#1360, ui-revamp §11.6): the wheel is pointer-only, so everything a
 * slice does is here too. Ask is row 1, Options is ⌘↵, Ticket is row 2 and Note is the Note tool
 * (`session.commands.ts`); these are the two left: Check and Open.
 */
import type { Command } from "../commands.js";
import { verb } from "./verbs.js";

export interface VerbCommandsCtx {
  /** Open the screen's design check (the frame header's chip); null = no screen of the app is showing. */
  showDesignCheck: (() => void) | null;
  /** Go into the selected component instance; null = the selection isn't one. */
  openComponentInstance: (() => void) | null;
  /** Go up one level, to the canvas; null = there is no canvas above this editor. */
  goUp: (() => void) | null;
}

export function verbCommands(ctx: VerbCommandsCtx): Command[] {
  const check = verb("check");
  return [
    { id: "design-check", title: check.title, group: "Canvas", keywords: "off-system tokens findings use token fix all intentional", disabled: !ctx.showDesignCheck, run: () => ctx.showDesignCheck?.() },
    {
      id: "open-instance",
      title: "Go into the selected component",
      group: "Selection",
      keywords: "instance definition go in one level",
      disabled: !ctx.openComponentInstance,
      ...(ctx.openComponentInstance ? {} : { reason: "Select a component instance" }),
      run: () => ctx.openComponentInstance?.(),
    },
    { id: "go-up", title: "Go up to the canvas", group: "Canvas", keywords: "back home screens up one level session", disabled: !ctx.goUp, run: () => ctx.goUp?.() },
  ];
}
