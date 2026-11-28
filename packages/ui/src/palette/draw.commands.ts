/** Draw on the page (#734): the palette's "Draw on the page" toggle (shortcut D). */
import type { Command } from "../commands.js";

export interface DrawCommandsCtx {
  canDraw: boolean;
  drawOn: boolean;
  toggleDraw: () => void;
}

export function drawCommands(ctx: DrawCommandsCtx): Command[] {
  return [
    {
      id: "draw",
      title: ctx.drawOn ? "Stop drawing" : "Draw on the page: sketch boxes, arrows and notes for the agent",
      group: "Canvas",
      keywords: "draw sketch annotate markup pen pencil box rectangle arrow circle note scribble mark screenshot",
      shortcut: "draw",
      disabled: !ctx.canDraw && !ctx.drawOn,
      run: ctx.toggleDraw,
    },
  ];
}
