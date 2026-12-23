/** New project: written, committed, in a folder of its own. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { discoverRoutes } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyProject, createProject, projectSlug, starterFiles } from "./starter.js";

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-starter-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("starter", () => {
  it("slugs a name", () => {
    expect(projectSlug("A habit tracker, for small teams!")).toBe("a-habit-tracker-for-small-teams");
    expect(projectSlug("   ")).toBe("new-project");
  });

  it("writes a React app with eight parts in the look that was chosen, and commits it", async () => {
    const dir = path.join(root, "portal");
    expect(await createProject(dir, "Client portal", { look: { color: "indigo", corners: "round", lettering: "bookish" } })).toEqual({
      path: dir,
      name: "Client portal",
      slug: "client-portal",
    });
    const tokens = readFileSync(path.join(dir, "src/tokens.css"), "utf8");
    expect(tokens).toMatch(/--color-accent: #4f46e5;[^]*--radius-md: 18px;[^]*--font: Georgia/);
    expect(readdirSync(path.join(dir, "src/components"))).toHaveLength(8);
    expect(readFileSync(path.join(dir, "src/pages/Home.tsx"), "utf8")).toContain("Client portal");
    expect(discoverRoutes(dir).routes.map((r) => [r.path, r.page?.file])).toEqual([["/", "src/pages/Home.tsx"]]);
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: dir }).toString()).toBe("");
  });

  it("starts on a library with its packages and none of its own parts", () => {
    const files = starterFiles("Portal", "portal", undefined, "mantine");
    expect(JSON.parse(files["package.json"]!).dependencies).toHaveProperty("@mantine/core");
    expect(files["src/main.tsx"]).toContain("<MantineProvider>");
    expect(Object.keys(files).filter((f) => f.startsWith("src/components"))).toEqual([]);
  });

  it("puts shadcn/ui's parts in before the first commit, and leaves nothing behind when that fails", async () => {
    const dir = path.join(root, "shad");
    await createProject(dir, "Shad", { library: "shadcn" }, async (at) => {
      writeFileSync(path.join(at, "components.json"), "{}");
      return { name: "shadcn/ui" };
    });
    expect(execFileSync("git", ["ls-files"], { cwd: dir }).toString()).toContain("components.json");
    const bad = path.join(root, "bad");
    await expect(createProject(bad, "Bad", { library: "shadcn" }, () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    expect(existsSync(bad)).toBe(false);
  });

  it("keeps the name out of code it can't be in", () => {
    for (const library of [undefined, "mui"])
      expect(starterFiles("Evil `${x}` <b>", "evil", undefined, library)["src/pages/Home.tsx"]).not.toMatch(/\$\{x\}|<b>/);
  });

  it("copies a project without its history, installed packages or secrets", async () => {
    const from = path.join(root, "from");
    await createProject(from, "From");
    for (const f of ["node_modules/x/index.js", ".inspa/settings.json", ".env.local", ".env.example"]) {
      mkdirSync(path.dirname(path.join(from, f)), { recursive: true });
      writeFileSync(path.join(from, f), "x");
    }
    for (const inGit of [true, false]) {
      if (!inGit) rmSync(path.join(from, ".git"), { recursive: true });
      const to = path.join(root, `copy-${inGit}`);
      copyProject(from, to, "The copy");
      expect(readdirSync(to).sort()).toEqual([
        ".env.example",
        ".git",
        ".gitignore",
        "README.md",
        "index.html",
        "package.json",
        "src",
        "tsconfig.json",
        "vite.config.ts",
      ]);
      expect(JSON.parse(readFileSync(path.join(to, "package.json"), "utf8")).name).toBe("the-copy");
    }
  });
});
