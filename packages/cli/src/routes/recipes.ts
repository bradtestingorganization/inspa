import { listRecipes, loadConfig, saveRecipe, type Recipe } from "@inspa/core";
import { getRecipesCommand, saveRecipeCommand } from "@inspa/protocol";
import { commandRead, commandRoute, NO_PROJECT, otherMethods, type CommandReply, type CommandRoute } from "../command-routes.js";

/** The route's refusal of a recipe without a name (also the router's, through {@link RECIPE_REFUSALS}). */
export const RECIPE_NAME_REFUSAL = `"name" is required`;
/** The route's refusal of a recipe without a prompt. */
export const RECIPE_PROMPT_REFUSAL = `"prompt" is required`;

const blank = (value: unknown): boolean => typeof value !== "string" || !value.trim();

/** The route's 400 for a body without a name or a prompt (a body that is no object has neither), else undefined. */
function missingField(body: unknown): { status: 400; body: { error: string } } | undefined {
  const { name, prompt } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (blank(name)) return { status: 400, body: { error: RECIPE_NAME_REFUSAL } };
  if (blank(prompt)) return { status: 400, body: { error: RECIPE_PROMPT_REFUSAL } };
  return undefined;
}

/**
 * Saving a recipe refuses in the route's own words, for the router's command check (command-check.ts
 * `ROUTE_REFUSALS`, #12): a body the schema refuses for a missing name or prompt gets this route's 400 `{ error }`. A
 * body with both, refused for its `scope` or `checks`, is left to the route, where core refuses it in its own words
 * before anything is written.
 */
export const RECIPE_REFUSALS: ReadonlyMap<string, (body: unknown) => { status: 400; body: unknown } | undefined> = new Map([
  [saveRecipeCommand.name, missingField],
]);

/** What the recipe commands need from the server. */
export interface RecipeCommandsContext {
  /** The project root; without one, the list is the built-in recipes alone and saving answers 404. */
  projectRoot?: string;
}

/**
 * `GET`/`POST /api/recipes` (prompt recipes, #295), as commands the router serves itself (command-routes.ts, #12),
 * moved from the node route here with no change in what they answer:
 *  - `GET /api/recipes` (`project.recipes`): the team's saved prompts, kept in inspa.config.json, followed by the
 *    recipes that ship with Inspa (`builtIn: true`, #1381). Without a project, the built-in ones alone. HEAD as GET.
 *  - `POST /api/recipes { name, prompt, scope?, checks? }` (`project.saveRecipe`, #295, #1381): save a prompt recipe
 *    into the project's `inspa.config.json` (other keys kept, 2-space JSON). It is an ordinary repo edit, so it shows
 *    up in git and goes out with the designer's other changes. → `{ recipes, file }`, the same list `GET` returns.
 *    404 without a project (before the body is read); an empty body reads as `{}`, so it is refused for its name.
 *  - Any other method: 405 "method not allowed", with or without a project, as the node route answered.
 */
export function createRecipeCommands(ctx: RecipeCommandsContext): CommandRoute[] {
  const root = ctx.projectRoot;
  const served: CommandRoute[] = [
    commandRead(getRecipesCommand, {}, () => ({ recipes: root ? listRecipes(loadConfig(root).recipes) : listRecipes() })),
    commandRoute(
      saveRecipeCommand,
      { before: () => (root ? undefined : NO_PROJECT), body: { maxBytes: 100_000, empty: {} } },
      (body): CommandReply => {
        const missing = missingField(body);
        if (missing) return [missing.status, missing.body];
        const { name, prompt, scope, checks } = body as Record<string, unknown>;
        // Scope and checks (#1381) are validated by saveRecipe; a bad value is the caller's mistake (400).
        const recipe = { name, prompt, ...(scope !== undefined ? { scope } : {}), ...(checks !== undefined ? { checks } : {}) } as Recipe;
        try {
          return [200, { recipes: listRecipes(saveRecipe(root!, recipe)), file: "inspa.config.json" }];
        } catch (e) {
          const message = (e as Error).message;
          return [/^A recipe's "(scope|checks)"/.test(message) ? 400 : 500, { error: message }];
        }
      },
    ),
  ];
  return [...served, otherMethods(getRecipesCommand, served)];
}
