/** Prompt recipes API (#295): GET/POST /api/recipes against inspa.config.json. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_RECIPES, listRecipes } from "@inspa/core";
import { startInspaServer, type InspaServer } from "../src/index.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));

let dir: string;
let server: InspaServer | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inspa-recipes-api-"));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function start(projectRoot: string | undefined = dir) {
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, ...(projectRoot ? { projectRoot } : {}) });
  return server;
}
const get = () => fetch(new URL("/api/recipes", server!.url));
const post = (body: unknown) =>
  fetch(new URL("/api/recipes", server!.url), {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(server!.url).origin },
    body: JSON.stringify(body),
  });

describe("/api/recipes", () => {
  // Before #1381 this was an empty list; the recipes that ship with Inspa are now always listed.
  it("lists only the built-in recipes without a config", async () => {
    await start();
    const { recipes } = (await (await get()).json()) as { recipes: Array<Record<string, unknown>> };
    expect(recipes).toEqual(listRecipes());
    expect(recipes.map((r) => r.name)).toEqual(["Critique this screen", "Add the empty state", "Make it match the system"]);
    expect(recipes.every((r) => r.builtIn === true)).toBe(true);
  });

  it("saves a recipe, round-tripping without clobbering other keys", async () => {
    const original = { tokens: ["src/tokens.css"], contextLines: 4, extra: { a: [1, 2] }, recipes: [{ name: "One", prompt: "first" }] };
    writeFileSync(join(dir, "inspa.config.json"), JSON.stringify(original, null, 2) + "\n");
    await start();
    const res = await post({ name: "Empty state", prompt: "Make this match the empty-state pattern" });
    expect(res.status).toBe(200);
    const want = [{ name: "One", prompt: "first" }, { name: "Empty state", prompt: "Make this match the empty-state pattern" }];
    // The team's recipes come first, then the built-in ones (#1381); only the team's are saved.
    expect(await res.json()).toEqual({ recipes: listRecipes(want), file: "inspa.config.json" });
    expect(readFileSync(join(dir, "inspa.config.json"), "utf8")).toBe(JSON.stringify({ ...original, recipes: want }, null, 2) + "\n");
    expect(await (await get()).json()).toEqual({ recipes: [...want, ...listRecipes()] });
  });

  it("saves and lists a recipe's scope and checks, with the text picking it sends (#1381)", async () => {
    await start();
    const res = await post({ name: "Tidy the screen", prompt: "Even out the spacing", scope: "screen", checks: ["accessibility", "design", "design"] });
    expect(res.status).toBe(200);
    const saved = { name: "Tidy the screen", prompt: "Even out the spacing", scope: "screen", checks: ["design", "accessibility"] };
    expect(JSON.parse(readFileSync(join(dir, "inspa.config.json"), "utf8"))).toEqual({ recipes: [saved] });
    const { recipes } = (await (await get()).json()) as { recipes: Array<Record<string, unknown>> };
    expect(recipes[0]).toEqual({
      ...saved,
      text:
        "Even out the spacing. Afterwards it must pass the Design Check (tokens and shared components only, no hard-coded colours, spacing, font sizes or radii)" +
        " and the accessibility check (WCAG AA contrast, every control labelled, focus visible).",
    });
    expect(recipes).toHaveLength(1 + BUILT_IN_RECIPES.length);
  });

  it("a team recipe with a built-in's name replaces it", async () => {
    writeFileSync(join(dir, "inspa.config.json"), JSON.stringify({ recipes: [{ name: "add the empty state", prompt: "Use <EmptyState>" }] }));
    await start();
    const { recipes } = (await (await get()).json()) as { recipes: Array<Record<string, unknown>> };
    expect(recipes.map((r) => r.name)).toEqual(["add the empty state", "Critique this screen", "Make it match the system"]);
    expect(recipes[0]).toEqual({ name: "add the empty state", prompt: "Use <EmptyState>" });
  });

  it("rejects an unknown scope or check with a 400 and saves nothing", async () => {
    await start();
    const scope = await post({ name: "x", prompt: "p", scope: "page" });
    expect(scope.status).toBe(400);
    expect((await scope.json()).error).toContain('"element", "screen", "session"');
    expect((await post({ name: "x", prompt: "p", checks: ["lint"] })).status).toBe(400);
    expect((await post({ name: "x", prompt: "p", checks: "design" })).status).toBe(400);
    expect(existsSync(join(dir, "inspa.config.json"))).toBe(false);
  });

  it("rejects a recipe without a name or prompt", async () => {
    await start();
    expect((await post({ name: "x" })).status).toBe(400);
    expect((await post({ prompt: "x" })).status).toBe(400);
  });

  it("needs a same-origin request or the token to save", async () => {
    await start();
    const res = await fetch(new URL("/api/recipes", server!.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "n", prompt: "p" }),
    });
    expect(res.status).toBe(403);
  });

  it("is a 500 with the reason when the config is broken", async () => {
    writeFileSync(join(dir, "inspa.config.json"), JSON.stringify({ recipes: [{ name: 1 }] }));
    await start();
    const res = await get();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("recipes[0].name");
  });
});
