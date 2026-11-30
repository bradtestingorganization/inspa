import type { IncomingMessage } from "node:http";
import { listRecipes, loadConfig, saveRecipe, type Recipe } from "@inspa/core";
import { saveRecipeCommand } from "@inspa/protocol";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { isRead, reply, replyWith, type RouteFactory } from "./types.js";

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

/**
 * `POST /api/recipes { name, prompt, scope?, checks? }` (#295, #1381): save a prompt recipe into
 * the project's `inspa.config.json` (other keys kept, 2-space JSON). It is an ordinary repo
 * edit, so it shows up in git and goes out with the designer's other changes.
 * → `{ recipes, file }`, the same list `GET` returns (the team's, then the built-in ones).
 */
async function postRecipe(req: IncomingMessage, projectRoot: string): Promise<[number, unknown]> {
  let body: unknown;
  try {
    body = await readJsonBody(req, { maxBytes: 100_000, empty: {} });
  } catch (e) {
    return [bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }];
  }
  const missing = missingField(body);
  if (missing) return [missing.status, missing.body];
  const { name, prompt, scope, checks } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  // Scope and checks (#1381) are validated by saveRecipe; a bad value is the caller's mistake (400).
  const recipe = { name, prompt, ...(scope !== undefined ? { scope } : {}), ...(checks !== undefined ? { checks } : {}) } as Recipe;
  try {
    return [200, { recipes: listRecipes(saveRecipe(projectRoot, recipe)), file: "inspa.config.json" }];
  } catch (e) {
    const message = (e as Error).message;
    return [/^A recipe's "(scope|checks)"/.test(message) ? 400 : 500, { error: message }];
  }
}

/**
 * `GET`/`POST /api/recipes` (prompt recipes, #295): the team's saved prompts, kept in
 * inspa.config.json, followed by the recipes that ship with Inspa (`builtIn: true`, #1381).
 */
export const createRecipesRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (path !== "/api/recipes") return false;
  const root = ctx.projectRoot;
  if (isRead(req)) return root ? replyWith(res, () => ({ recipes: listRecipes(loadConfig(root).recipes) })) : reply(res, { recipes: listRecipes() });
  if (req.method === "POST") {
    if (!root) return reply(res, { error: "no project root" }, 404);
    void postRecipe(req, root).then(([status, body]) => reply(res, body, status));
    return true;
  }
  return reply(res, { error: "method not allowed" }, 405);
};
