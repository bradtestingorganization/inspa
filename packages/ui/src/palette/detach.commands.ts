/** Detach instance (#495): inline the selected repo component instance as plain JSX. */
import type { Command } from "../commands.js";

export interface DetachCommandsCtx {
  /** Why "Detach instance" is disabled (no instance selected, no server support), or null. */
  detachReason: string | null;
  /** An edit is running. */
  pending: boolean;
  detach: () => void;
}

export function detachCommands(ctx: DetachCommandsCtx): Command[] {
  return [
    {
      id: "detach-instance",
      title: "Detach instance",
      group: "Selection",
      keywords: "detach inline component instance unlink diverge plain jsx copy markup",
      disabled: !!ctx.detachReason || ctx.pending,
      ...(ctx.detachReason ? { reason: ctx.detachReason } : {}),
      run: ctx.detach,
    },
  ];
}
