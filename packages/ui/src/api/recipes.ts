// Prompt recipes (`/api/recipes`).
import type { Http } from "./http.js";

/** What a recipe expects to act on (#1381). Mirrors core's `RECIPE_SCOPES`. */
export const RECIPE_SCOPES = ["element", "screen", "session"] as const;
export type RecipeScope = (typeof RECIPE_SCOPES)[number];

/** Checks a recipe asks for after its change (#1381). Mirrors core's `RECIPE_CHECKS`. */
export const RECIPE_CHECKS = ["design", "accessibility"] as const;
export type RecipeCheck = (typeof RECIPE_CHECKS)[number];

/** A saved prompt (#295) with its optional scope and checks (#1381). Mirrors core's `ListedRecipe`. */
export interface Recipe {
  name: string;
  prompt: string;
  /** What it expects to act on; absent means whatever is selected. */
  scope?: RecipeScope;
  /** Checks to run after its change. */
  checks?: RecipeCheck[];
  /** True for a recipe that ships with Inspa (not in `inspa.config.json`). */
  builtIn?: boolean;
  /** True when it asks the agent to report without changing files. */
  readOnly?: boolean;
  /** What picking it puts in the prompt (the prompt plus its checks line); absent means `prompt`. */
  text?: string;
}

/** The text picking a recipe puts in the prompt. */
export const recipeText = (r: Recipe): string => r.text ?? r.prompt;

function parseRecipe(v: unknown): Recipe | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r.name !== "string" || typeof r.prompt !== "string") return undefined;
  const out: Recipe = { name: r.name, prompt: r.prompt };
  // Unknown scopes and checks (a newer server, a hand-edited config) are dropped, not fatal.
  if ((RECIPE_SCOPES as readonly unknown[]).includes(r.scope)) out.scope = r.scope as RecipeScope;
  if (Array.isArray(r.checks)) {
    const given = r.checks as unknown[];
    const checks = RECIPE_CHECKS.filter((c) => given.includes(c));
    if (checks.length) out.checks = checks;
  }
  if (r.builtIn === true) out.builtIn = true;
  if (r.readOnly === true) out.readOnly = true;
  if (typeof r.text === "string" && r.text.trim()) out.text = r.text;
  return out;
}

/** The well-formed recipes in a `/api/recipes` response. */
export function parseRecipes(v: unknown): Recipe[] {
  const list = v && typeof v === "object" ? (v as { recipes?: unknown }).recipes : undefined;
  if (!Array.isArray(list)) return [];
  return list.map(parseRecipe).filter((r): r is Recipe => !!r);
}

export interface RecipesApi {
  /**
   * Prompt recipes (#295): the team's saved prompts from `inspa.config.json`, then the ones
   * that ship with Inspa (#1381) (`GET /api/recipes`).
   */
  getRecipes?(): Promise<Recipe[]>;
  /** Prompt recipes (#295): save one into `inspa.config.json` (`POST /api/recipes`); resolves with all recipes. */
  saveRecipe?(recipe: Recipe): Promise<Recipe[]>;
}

export function recipesApi({ call }: Http): RecipesApi {
  return {
    async getRecipes() {
      return parseRecipes(await call<unknown>("/api/recipes"));
    },
    async saveRecipe(recipe) {
      return parseRecipes(
        await call<unknown>("/api/recipes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(recipe) }),
      );
    },
  };
}
