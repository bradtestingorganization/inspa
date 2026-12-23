/** New project: written, committed, in a folder of its own. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addRouteDeclaration, discoverRoutes } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { firstPageCode, firstPages } from "./first-pages.js";
import { copyProject, createProject, LIBRARIES, projectSlug, starterFiles } from "./starter.js";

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

  it("writes a React app with eight parts in the look that was chosen and no page, and commits it", async () => {
    const dir = path.join(root, "portal");
    expect(await createProject(dir, "Client portal", { look: { color: "indigo", corners: "round", lettering: "bookish" } })).toEqual({
      path: dir,
      name: "Client portal",
      slug: "client-portal",
    });
    const tokens = readFileSync(path.join(dir, "src/tokens.css"), "utf8");
    expect(tokens).toMatch(/--color-accent: #4f46e5;[^]*--radius-md: 18px;[^]*--font: Georgia/);
    expect(readdirSync(path.join(dir, "src/components"))).toHaveLength(8);
    expect(existsSync(path.join(dir, "src/pages"))).toBe(false);
    expect(discoverRoutes(dir)).toEqual({ router: "react-router", routes: [], emptyRouter: "src/App.tsx" });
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

  it("has ready-made first pages in its own parts, or one on its library, that become the app's /", () => {
    const at = (name: string, library?: string) => {
      const dir = path.join(root, name);
      for (const [file, text] of Object.entries(starterFiles("Evil `${x}` <b>", name, undefined, library))) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(path.join(dir, file), text);
      }
      return dir;
    };
    expect(firstPages(at("own")).map((p) => p.id)).toEqual(["landing", "dashboard", "sign-in", "settings"]);
    for (const library of ["mui", "radix", "mantine", "chakra", "heroui", "antd", "react-aria"])
      expect(firstPageCode(at(library, library), "simple")).toContain(LIBRARIES[library]!.app("Evil x b").split("\n")[0]);
    expect(firstPages(path.join(root, "nothing"))).toEqual([]);
    for (const { id } of firstPages(path.join(root, "own"))) {
      const dir = at(`own-${id}`);
      const code = firstPageCode(dir, id)!;
      expect(code).not.toMatch(/\$\{x\}|<b>/);
      mkdirSync(path.join(dir, "src/pages"));
      writeFileSync(path.join(dir, "src/pages/Home.tsx"), code);
      addRouteDeclaration(dir, "/", "src/pages/Home.tsx", "Home");
      expect(discoverRoutes(dir).routes.map((r) => [r.path, r.page?.file])).toEqual([["/", "src/pages/Home.tsx"]]);
    }
    expect(readFileSync(path.join(root, "own-landing/src/App.tsx"), "utf8")).toBe(`import { BrowserRouter, Route, Routes } from "react-router";
import { Home } from "./pages/Home";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* One route for each page. */}
        <Route path="/" element={<Home />} />
      </Routes>
    </BrowserRouter>
  );
}
`);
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
      expect(JSON.parse(readFileSync(path.join(to, "package.json"), "utf8"))).toMatchObject({ name: "the-copy", productName: "The copy" });
    }
  });
});
