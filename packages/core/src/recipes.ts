/**
 * Recipes (#295, #1381): the prompts a team reuses. A recipe carries its prompt, the scope it
 * expects (one element, the open screen, the whole session) and the checks to run after its
 * change (the Design Check, the accessibility check). The team's own live in `inspa.config.json`
 * (`loadConfig`, `saveRecipe` in context.ts); the built-in ones below ship with Inspa.
 *
 * Pure: no fs. The server lists them with `listRecipes(loadConfig(root).recipes)`.
 */
import type { Recipe, RecipeCheck, RecipeScope } from "./context.js";

/** A recipe as the server lists it: the team's, or one that ships with Inspa. */
export interface ListedRecipe extends Recipe {
  /** True for a recipe that ships with Inspa (not in `inspa.config.json`). */
  builtIn?: true;
  /**
   * True when the recipe asks the agent to look and report without changing files
   * ("Critique this screen"). The prompt itself says so; this lets a UI label it.
   */
  readOnly?: true;
  /** What picking it puts in the prompt: `recipePrompt(recipe)` (the prompt plus its checks line). */
  text?: string;
}

/**
 * The recipes that ship with Inspa (#1381). A recipe in `inspa.config.json` with the same
 * name (case-insensitive) replaces the built-in one, so a team can retune the wording.
 */
export const BUILT_IN_RECIPES: readonly ListedRecipe[] = [
  {
    name: "Critique this screen",
    scope: "screen",
    checks: ["design", "accessibility"],
    builtIn: true,
    readOnly: true,
    prompt:
      "Critique this screen as a senior product designer. Do not change any file. " +
      "Look at its layout, hierarchy, spacing, copy and states, at the screenshot when one is attached, " +
      "and at what the Design Check and the accessibility check would flag (off-system colours and spacing, raw elements " +
      "where a shared component exists, low contrast, unlabelled controls). " +
      "Reply with at most seven suggestions, most important first. For each: the element (component and file:line), " +
      "what is wrong, and the fix using this project's tokens and components.",
  },
  {
    name: "Add the empty state",
    scope: "screen",
    checks: ["design", "accessibility"],
    builtIn: true,
    prompt:
      "Add the empty state for this screen: what it shows when there is no data yet. " +
      "Use the project's existing empty-state pattern or component when there is one; otherwise one short line of copy " +
      "that says what will appear here and one primary action to create the first item, built from shared components and tokens. " +
      "Leave the filled state as it is.",
  },
  {
    name: "Make it match the system",
    scope: "element",
    checks: ["design"],
    builtIn: true,
    prompt:
      "Make this match the design system. Replace hard-coded colours, spacing, font sizes and radii with the nearest tokens, " +
      "and raw elements with the shared component that wraps them. Keep how it looks as close as the tokens allow, " +
      "and change nothing else.",
  },
];

/**
 * Every recipe to show: the team's (in config order), then the built-in ones the team has not
 * replaced by name.
 */
export function listRecipes(own: readonly Recipe[] = []): ListedRecipe[] {
  const taken = new Set(own.map((r) => r.name.trim().toLowerCase()));
  const all: ListedRecipe[] = [...own, ...BUILT_IN_RECIPES.filter((r) => !taken.has(r.name.toLowerCase()))];
  // `text` only when it differs from the prompt, so a plain recipe is listed exactly as it is saved.
  return all.map((r) => {
    const text = recipePrompt(r);
    return text === r.prompt ? { ...r } : { ...r, text };
  });
}

/** How each scope reads in the UI and in docs. */
export const RECIPE_SCOPE_LABELS: Record<RecipeScope, string> = { element: "Element", screen: "Screen", session: "Session" };

/** How each check reads in the UI, in docs and in the prompt. */
export const RECIPE_CHECK_LABELS: Record<RecipeCheck, string> = { design: "Design check", accessibility: "Accessibility" };

const CHECK_LINES: Record<RecipeCheck, string> = {
  design: "the Design Check (tokens and shared components only, no hard-coded colours, spacing, font sizes or radii)",
  accessibility: "the accessibility check (WCAG AA contrast, every control labelled, focus visible)",
};

/**
 * The text a recipe sends: its prompt, then one sentence naming the checks that run on the result,
 * so the agent works to them. A recipe without checks sends its prompt unchanged, and so does a
 * read-only one (it changes nothing to check; its checks say what the critique looks at).
 */
export function recipePrompt(recipe: Pick<ListedRecipe, "prompt" | "checks" | "readOnly">): string {
  if (!recipe.checks?.length || recipe.readOnly) return recipe.prompt;
  // One line: the prompt field is single-line, so the checks follow the prompt as a sentence.
  const prompt = recipe.prompt.trim();
  const stop = /[.!?:;]$/.test(prompt) ? "" : ".";
  return `${prompt}${stop} Afterwards it must pass ${recipe.checks.map((c) => CHECK_LINES[c]).join(" and ")}.`;
}
