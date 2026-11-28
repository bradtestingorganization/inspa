/** Start from zero (Ink v8): a new project from the built-in starter, committed, in a folder of its own. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProject, freeFolder, projectSlug, starterFiles } from "./starter.js";

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-starter-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("starter", () => {
  it("slugs a name, and finds a free folder", () => {
    expect(projectSlug("A habit tracker, for small teams!")).toBe("a-habit-tracker-for-small-teams");
    expect(projectSlug("   ")).toBe("new-project");
    expect(path.basename(freeFolder(root, "x"))).toBe("x");
  });

  it("writes a React + Vite project with the inspa plugin and commits it; a second one gets its own folder", () => {
    const made = createProject(root, "Habit tracker", "^0.2.0");
    expect(made).toMatchObject({ name: "Habit tracker", slug: "habit-tracker" });
    const pkg = JSON.parse(readFileSync(path.join(made.path, "package.json"), "utf8"));
    expect(pkg.devDependencies["@inspa/vite-plugin"]).toBe("^0.2.0");
    expect(readFileSync(path.join(made.path, "vite.config.ts"), "utf8")).toContain("inspa()");
    expect(readFileSync(path.join(made.path, "src/App.tsx"), "utf8")).toContain("Habit tracker");
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: made.path }).toString()).toBe("");
    expect(execFileSync("git", ["log", "--oneline"], { cwd: made.path }).toString()).toContain("Start Habit tracker with inspa");
    expect(createProject(root, "Habit tracker", "^0.2.0").path).toBe(path.join(root, "habit-tracker-2"));
    expect(existsSync(path.join(root, "habit-tracker-2", "src", "tokens.css"))).toBe(true);
  });

  it("keeps the name out of code it can't be in", () => {
    expect(starterFiles("Evil `${x}` <b>", "evil", "^1")["src/App.tsx"]).not.toMatch(/\$\{x\}|<b>/);
    for (const kit of ["shell", "blank"] as const) expect(starterFiles("Evil `${x}` <b>", "evil", "^1", kit)["src/App.tsx"]).not.toMatch(/\$\{x\}|<b>/);
  });

  it("starter kits (change list C2): the kit, an app shell, or the tokens alone", () => {
    const kit = starterFiles("Tracker", "tracker", "^1");
    expect(Object.keys(kit)).toEqual(expect.arrayContaining(["src/components/Button.tsx", "src/components/Card.tsx", "src/tokens.css"]));
    expect(kit["src/components/Shell.tsx"]).toBeUndefined();
    const shell = starterFiles("Tracker", "tracker", "^1", "shell");
    expect(shell["src/App.tsx"]).toContain("<Shell nav=");
    expect(shell["src/components/Shell.tsx"]).toContain("export function Shell");
    const blank = starterFiles("Tracker", "tracker", "^1", "blank");
    expect(blank["src/components/Button.tsx"]).toBeUndefined();
    expect(blank["src/tokens.css"]).toContain("--space-4");
    expect(blank["src/App.tsx"]).toContain("Tracker");
    expect(blank["src/App.tsx"]).not.toContain("import");
    expect(existsSync(path.join(createProject(root, "Shelled", "^1", "shell").path, "src/components/Shell.tsx"))).toBe(true);
  });
});
