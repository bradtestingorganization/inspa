/** Prompt recipes in inspa.config.json (#295). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_RECIPES, listRecipes, loadConfig, RECIPE_CHECKS, RECIPE_SCOPES, recipePrompt, saveRecipe, type Recipe } from "./index.js";

let dir: string;
const cfgFile = () => path.join(dir, "inspa.config.json");
const writeCfg = (v: unknown) => writeFileSync(cfgFile(), typeof v === "string" ? v : JSON.stringify(v));

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-recipes-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("recipes in loadConfig", () => {
  it("reads a valid recipes array", () => {
    writeCfg({ recipes: [{ name: "Tighten", prompt: "Use the 8px spacing scale" }] });
    expect(loadConfig(dir).recipes).toEqual([{ name: "Tighten", prompt: "Use the 8px spacing scale" }]);
  });

  it("missing recipes means none, and no error", () => {
    writeCfg({ contextLines: 3 });
    expect(loadConfig(dir)).toEqual({ contextLines: 3 });
    expect(loadConfig(path.join(dir, "nope"))).toEqual({});
  });

  it.each([
    [{ recipes: "x" }, /"recipes" must be an array/],
    [{ recipes: [1] }, /"recipes\[0\]" must be an object/],
    [{ recipes: [{ name: "a" }] }, /"recipes\[0\]\.prompt" must be a non-empty string/],
    [{ recipes: [{ name: 3, prompt: "p" }] }, /"recipes\[0\]\.name" must be a non-empty string/],
    [{ recipes: [{ name: "a", prompt: "p" }, { name: "", prompt: "p" }] }, /"recipes\[1\]\.name"/],
  ])("rejects wrong types: %j", (cfg, msg) => {
    writeCfg(cfg);
    expect(() => loadConfig(dir)).toThrow(msg);
    expect(() => loadConfig(dir)).toThrow(/Invalid inspa\.config\.json/);
  });
});

describe("saveRecipe", () => {
  it("appends to the config, keeping other keys, written as 2-space JSON", () => {
    writeCfg({ tokens: ["src/tokens.css"], custom: { keep: true }, recipes: [{ name: "One", prompt: "first" }] });
    const list = saveRecipe(dir, { name: "Two", prompt: "second" });
    expect(list).toEqual([
      { name: "One", prompt: "first" },
      { name: "Two", prompt: "second" },
    ]);
    const text = readFileSync(cfgFile(), "utf8");
    expect(text).toBe(
      JSON.stringify(
        { tokens: ["src/tokens.css"], custom: { keep: true }, recipes: [{ name: "One", prompt: "first" }, { name: "Two", prompt: "second" }] },
        null,
        2,
      ) + "\n",
    );
    expect(loadConfig(dir).tokens).toEqual(["src/tokens.css"]);
  });

  it("creates the file when there is none, and replaces a recipe with the same name", () => {
    saveRecipe(dir, { name: "Spacing", prompt: "old" });
    expect(saveRecipe(dir, { name: " spacing ", prompt: " new " })).toEqual([{ name: "spacing", prompt: "new" }]);
    expect(loadConfig(dir).recipes).toEqual([{ name: "spacing", prompt: "new" }]);
  });

  it("refuses empty recipes and broken configs without touching the file", () => {
    expect(() => saveRecipe(dir, { name: "", prompt: "p" })).toThrow(/name/);
    expect(() => saveRecipe(dir, { name: "n", prompt: "  " })).toThrow(/prompt/);
    writeCfg("{nope");
    expect(() => saveRecipe(dir, { name: "n", prompt: "p" })).toThrow(/inspa\.config\.json/);
    expect(readFileSync(cfgFile(), "utf8")).toBe("{nope");
  });
});

describe("recipes that carry their scope and checks (#1381)", () => {
  it("reads scope and checks, in a fixed order and without duplicates", () => {
    writeCfg({
      recipes: [
        { name: "Old", prompt: "plain" },
        { name: "Empty", prompt: "p", scope: "screen", checks: ["accessibility", "design", "accessibility"] },
        { name: "All", prompt: "p", scope: "session", checks: [] },
      ],
    });
    expect(loadConfig(dir).recipes).toEqual([
      { name: "Old", prompt: "plain" },
      { name: "Empty", prompt: "p", scope: "screen", checks: ["design", "accessibility"] },
      { name: "All", prompt: "p", scope: "session" },
    ]);
    expect(RECIPE_SCOPES).toEqual(["element", "screen", "session"]);
    expect(RECIPE_CHECKS).toEqual(["design", "accessibility"]);
  });

  it.each([
    [{ recipes: [{ name: "a", prompt: "p", scope: "page" }] }, /"recipes\[0\]\.scope" must be one of "element", "screen", "session"/],
    [{ recipes: [{ name: "a", prompt: "p", scope: 3 }] }, /"recipes\[0\]\.scope"/],
    [{ recipes: [{ name: "a", prompt: "p" }, { name: "b", prompt: "p", checks: "design" }] }, /"recipes\[1\]\.checks" must be an array of "design" and\/or "accessibility"/],
    [{ recipes: [{ name: "a", prompt: "p", checks: ["lint"] }] }, /"recipes\[0\]\.checks"/],
  ])("rejects an unknown scope or check: %j", (cfg, msg) => {
    writeCfg(cfg);
    expect(() => loadConfig(dir)).toThrow(msg);
    expect(() => loadConfig(dir)).toThrow(/Invalid inspa\.config\.json/);
  });

  it("saveRecipe keeps scope and checks, and refuses bad ones without touching the file", () => {
    expect(saveRecipe(dir, { name: "Empty", prompt: "p", scope: "screen", checks: ["accessibility"] })).toEqual([
      { name: "Empty", prompt: "p", scope: "screen", checks: ["accessibility"] },
    ]);
    const before = readFileSync(cfgFile(), "utf8");
    expect(() => saveRecipe(dir, { name: "x", prompt: "p", scope: "page" } as unknown as Recipe)).toThrow(/A recipe's "scope" must be one of/);
    expect(() => saveRecipe(dir, { name: "x", prompt: "p", checks: ["lint"] } as unknown as Recipe)).toThrow(/A recipe's "checks"/);
    expect(readFileSync(cfgFile(), "utf8")).toBe(before);
    // Saving again without them drops them: the recipe is replaced whole.
    expect(saveRecipe(dir, { name: "empty", prompt: "q" })).toEqual([{ name: "empty", prompt: "q" }]);
  });
});

describe("built-in recipes (#1381)", () => {
  it("ships the three the ticket names, each with a scope and checks", () => {
    expect(BUILT_IN_RECIPES.map((r) => [r.name, r.scope, r.checks])).toEqual([
      ["Critique this screen", "screen", ["design", "accessibility"]],
      ["Add the empty state", "screen", ["design", "accessibility"]],
      ["Make it match the system", "element", ["design"]],
    ]);
    expect(BUILT_IN_RECIPES.every((r) => r.builtIn === true && r.prompt.length > 40)).toBe(true);
  });

  it("the critique is read-only: it says so to the agent and gets no 'must pass' line", () => {
    const critique = BUILT_IN_RECIPES[0]!;
    expect(critique.readOnly).toBe(true);
    expect(critique.prompt).toContain("Do not change any file.");
    expect(recipePrompt(critique)).toBe(critique.prompt);
    expect(BUILT_IN_RECIPES.filter((r) => r.readOnly)).toHaveLength(1);
  });

  it("lists the team's recipes first, then the built-in ones", () => {
    const own = [{ name: "Tighten", prompt: "Use the 8px scale" }];
    const all = listRecipes(own);
    expect(all.map((r) => r.name)).toEqual(["Tighten", "Critique this screen", "Add the empty state", "Make it match the system"]);
    expect(all[0]).toEqual(own[0]);
    expect(listRecipes().map((r) => r.name)).toEqual(BUILT_IN_RECIPES.map((r) => r.name));
  });

  it("a team recipe with the same name replaces the built-in one, whatever its case", () => {
    const all = listRecipes([{ name: "make it MATCH the system", prompt: "Ours" }]);
    expect(all.map((r) => r.name)).toEqual(["make it MATCH the system", "Critique this screen", "Add the empty state"]);
    expect(all[0]).toEqual({ name: "make it MATCH the system", prompt: "Ours" });
  });

  it("does not hand out the built-in objects themselves", () => {
    listRecipes()[0]!.prompt = "changed";
    expect(BUILT_IN_RECIPES[0]!.prompt).toContain("Critique this screen");
  });
});

describe("recipePrompt (#1381)", () => {
  it("sends a recipe without checks unchanged", () => {
    expect(recipePrompt({ prompt: "Use the 8px scale" })).toBe("Use the 8px scale");
    expect(recipePrompt({ prompt: "x", checks: [] })).toBe("x");
    expect(listRecipes([{ name: "n", prompt: "x" }])[0]).not.toHaveProperty("text");
  });

  it("names the checks the result must pass", () => {
    expect(recipePrompt({ prompt: "Tidy this", checks: ["design"] })).toBe(
      "Tidy this. Afterwards it must pass the Design Check (tokens and shared components only, no hard-coded colours, spacing, font sizes or radii).",
    );
    const both = recipePrompt({ prompt: "Tidy this", checks: ["design", "accessibility"] });
    expect(both).toContain("the Design Check (");
    expect(both).toContain(" and the accessibility check (WCAG AA contrast, every control labelled, focus visible).");
    expect(listRecipes([{ name: "n", prompt: "Tidy this", checks: ["design", "accessibility"] }])[0]!.text).toBe(both);
    // One line (the prompt field is single-line), and no doubled full stop.
    expect(both).not.toContain("\n");
    expect(recipePrompt({ prompt: "Tidy this. ", checks: ["design"] })).toMatch(/^Tidy this\. Afterwards it must pass /);
  });
});
