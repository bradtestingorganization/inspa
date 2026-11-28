/** Prompt commands: send, and one per saved recipe. */
import type { Recipe } from "../api.js";
import type { Command } from "../commands.js";

export interface PromptCommandsCtx {
  canSubmit: boolean;
  send: () => void;
  /** An edit is running. */
  pending: boolean;
  recipes: readonly Recipe[];
  pickRecipe: (r: Recipe) => void;
}

export function promptCommands(ctx: PromptCommandsCtx): Command[] {
  return [
    { id: "send", title: "Send the prompt", group: "Prompt", keywords: "apply submit", shortcut: "send", disabled: !ctx.canSubmit, run: ctx.send },
    ...ctx.recipes.map((r) => ({
      id: `recipe-${r.name}`,
      title: `Recipe: ${r.name}`,
      group: "Prompt",
      keywords: `saved prompt ${r.prompt}`,
      section: "recent" as const,
      disabled: ctx.pending,
      run: () => ctx.pickRecipe(r),
    })),
  ];
}
