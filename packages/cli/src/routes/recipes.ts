import type { IncomingMessage } from "node:http";
import { listRecipes, loadConfig, saveRecipe, type Recipe } from "@inspa/core";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { isRead, reply, replyWith, type RouteFactory } from "./types.js";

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
  const { name, prompt, scope, checks } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim()) return [400, { error: `"name" is required` }];
  if (typeof prompt !== "string" || !prompt.trim()) return [400, { error: `"prompt" is required` }];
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
