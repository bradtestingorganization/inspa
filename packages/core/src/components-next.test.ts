import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearComponentCache, componentCatalog, componentDetail, isNextRouteFile } from "./components.js";

const dirs: string[] = [];

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-next-comp-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    const f = path.join(root, rel);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, text);
  }
  return root;
}

afterEach(() => {
  for (const d of dirs.splice(0)) {
    clearComponentCache(d);
    rmSync(d, { recursive: true, force: true });
  }
});

const comp = (name: string, def = true) => `export ${def ? "default " : ""}function ${name}() { return <div><Card /></div>; }\n`;
const names = (root: string, config = {}) => componentCatalog(root, config).map((c) => `${c.file}#${c.name}`).sort();
const NEXT_PKG = JSON.stringify({ dependencies: { next: "15.0.0", react: "19.0.0" } });

describe("isNextRouteFile (#1216)", () => {
  it("matches App Router special files and every Pages Router file", () => {
    for (const f of [
      "app/page.tsx",
      "app/layout.tsx",
      "app/(marketing)/about/page.jsx",
      "app/[id]/loading.ts",
      "app/error.js",
      "app/global-error.tsx",
      "app/not-found.tsx",
      "app/@modal/default.tsx",
      "app/api/route.ts",
      "app/template.mjs",
      "src/app/dashboard/page.tsx",
      "pages/index.tsx",
      "pages/_app.tsx",
      "pages/_document.jsx",
      "pages/blog/[slug].tsx",
      "src/pages/about.js",
    ]) {
      expect(isNextRouteFile(f), f).toBe(true);
    }
    for (const f of [
      "app/_components/Card.tsx",
      "app/dashboard/Chart.tsx",
      "app/pages.tsx",
      "app/page-header.tsx",
      "src/components/page.tsx",
      "lib/app/page.tsx",
      "components/pages/Thing.tsx",
    ]) {
      expect(isNextRouteFile(f), f).toBe(false);
    }
  });
});

describe("componentCatalog in a Next app (#1216)", () => {
  it("App Router: drops page/layout/loading/not-found, keeps components in non-route files under app/", () => {
    const root = tree({
      "package.json": NEXT_PKG,
      "app/layout.tsx": comp("RootLayout"),
      "app/page.tsx": comp("Page"),
      "app/loading.tsx": comp("Loading"),
      "app/not-found.tsx": comp("NotFound"),
      "app/dashboard/page.tsx": comp("DashboardPage"),
      "app/dashboard/Chart.tsx": comp("Chart", false),
      "app/_components/Card.tsx": "export function Card() { return <div />; }\n",
    });
    expect(names(root)).toEqual(["app/_components/Card.tsx#Card", "app/dashboard/Chart.tsx#Chart"]);
    // Route files still count as call sites of the components they render.
    const card = componentCatalog(root).find((c) => c.name === "Card")!;
    expect(card.uses).toBe(6);
    expect(componentDetail(root, "RootLayout")).toBeUndefined();
  });

  it("Pages Router (next.config.js, src/ layout): every file under pages/ is a route", () => {
    const root = tree({
      "next.config.js": "module.exports = {};\n",
      "src/pages/_app.tsx": comp("MyApp"),
      "src/pages/_document.tsx": comp("Document"),
      "src/pages/index.tsx": comp("Home"),
      "src/pages/blog/[slug].tsx": comp("Post"),
      "src/components/Nav.tsx": "export function Nav() { return <nav />; }\n",
    });
    expect(names(root)).toEqual(["src/components/Nav.tsx#Nav"]);
  });

  it("src/app layout", () => {
    const root = tree({
      "next.config.mjs": "export default {};\n",
      "src/app/layout.tsx": comp("RootLayout"),
      "src/app/settings/template.tsx": comp("Template"),
      "src/app/settings/Panel.tsx": comp("Panel", false),
    });
    expect(names(root)).toEqual(["src/app/settings/Panel.tsx#Panel"]);
  });

  it("explicit config.components dirs win over the route exclusion", () => {
    const root = tree({
      "package.json": NEXT_PKG,
      "pages/index.tsx": comp("Home"),
      "pages/kit/Button.tsx": "export function Button() { return <button />; }\n",
    });
    expect(names(root)).toEqual([]);
    expect(names(root, { components: ["pages/kit"] })).toEqual(["pages/kit/Button.tsx#Button"]);
  });
});

describe("componentCatalog in a Vite app is unaffected (#1216)", () => {
  it("keeps components in a pages/ folder and in files named page/layout", () => {
    const root = tree({
      "package.json": JSON.stringify({ dependencies: { react: "19.0.0", vite: "6.0.0" } }),
      "vite.config.ts": "export default {};\n",
      "src/pages/Home.tsx": comp("Home"),
      "pages/Settings.tsx": comp("Settings"),
      "app/layout.tsx": comp("Layout"),
    });
    expect(names(root)).toEqual(["app/layout.tsx#Layout", "pages/Settings.tsx#Settings", "src/pages/Home.tsx#Home"]);
  });
});
