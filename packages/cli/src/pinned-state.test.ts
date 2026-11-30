import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pinnedRecipes } from "./pinned-state.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(workspace?: unknown): string {
  const root = mkdtempSync(join(tmpdir(), "inspa-pins-"));
  dirs.push(root);
  if (workspace) {
    mkdirSync(join(root, ".inspa"), { recursive: true });
    writeFileSync(join(root, ".inspa", "workspace.json"), JSON.stringify(workspace));
  }
  return root;
}

describe("pinnedRecipes", () => {
  it("finds the recipes of the pins asked for in the canvas workspace, and nothing else", async () => {
    const recipe = { route: "/invoices?tab=draft", state: null, steps: [] };
    const root = project({
      schemaVersion: 2,
      screens: [
        { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
        {
          id: "s2",
          route: "/invoices",
          label: "Invoices",
          viewport: "desktop",
          x: 1440,
          y: 0,
          w: 1280,
          h: 800,
          pinned: [{ id: "pin-drafts", name: "Invoices · Drafts", kind: "modal", route: "/invoices", recipe }],
        },
      ],
    });
    const found = await pinnedRecipes(root, ["pin-drafts", "pin-gone", "empty"]);
    expect([...found.keys()]).toEqual(["pin-drafts"]);
    expect(found.get("pin-drafts")).toEqual(recipe);
  });

  it("is empty with no pin asked for, and with no workspace", async () => {
    expect((await pinnedRecipes(project(), ["pin-x"])).size).toBe(0);
    expect((await pinnedRecipes(project(), ["empty"])).size).toBe(0);
  });
});
