import { type Dispatch, type MutableRefObject, type RefObject, type SetStateAction, useEffect, useState } from "react";
import { type InspaApi, type Recipe, recipeText } from "../api.js";
import type { AppCommandContext } from "../palette/index.js";
import type { RightTab } from "../shell/RightPanel.js";

/** Prompt recipes (#295): the team's saved prompts from inspa.config.json. */
export function useRecipes({
  api,
  prompt,
  setPrompt,
  historyAt,
  setRightTab,
  setRightCollapsed,
  inputRef,
}: {
  api: InspaApi;
  prompt: string;
  setPrompt: Dispatch<SetStateAction<string>>;
  /** ↑ / ↓ prompt history: the index being shown, or null. Picking a recipe ends the walk. */
  historyAt: MutableRefObject<number | null>;
  setRightTab: (t: RightTab) => void;
  setRightCollapsed: (collapsed: boolean) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  // Prompt recipes (#295), read from inspa.config.json once.
  useEffect(() => {
    if (!api.getRecipes) return;
    let live = true;
    api.getRecipes().then(
      (r) => live && setRecipes(r),
      () => live && setRecipes([]),
    );
    return () => {
      live = false;
    };
  }, [api]);
  /** Fill the prompt from a recipe (#295); it stays editable before sending. */
  const pickRecipe = (r: Recipe) => {
    historyAt.current = null;
    setPrompt(recipeText(r)); // the prompt plus its checks line (#1381)
    setRightTab("prompt");
    setRightCollapsed(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };
  const saveRecipe = api.saveRecipe
    ? async (name: string) => {
        setRecipes(await api.saveRecipe!({ name, prompt: prompt.trim() }));
      }
    : undefined;
  const commands = {
    recipes,
    pickRecipe,
  } satisfies Partial<AppCommandContext>;
  return { recipes, pickRecipe, saveRecipe, commands };
}
