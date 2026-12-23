import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverRoutes } from "../routes.js";
import { planPageRemoval, RemoveError, removeComponent, removePage, removePrototype } from "./remove-things.js";

const dirs: string[] = [];
function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-remove-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries({ "package.json": '{"name":"app"}', ...files })) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const read = (root: string, f: string) => readFileSync(path.join(root, f), "utf8");
const page = (name: string, inside = name) => `export function ${name}() {\n  return <main>${inside}</main>;\n}\n`;

const ROUTER = `import { Route, Routes } from "react-router-dom";
import { Home } from "./pages/Home";
import { Plans } from "./pages/Plans";
import { Team, Old } from "./pages/Team";
import { Nav } from "./Nav";

export function App() {
  return (
    <>
      <Nav />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/plans" element={<Plans />} />
        <Route path="/team" element={<Team />} />
        <Route path="/old" element={<Old />} />
      </Routes>
    </>
  );
}
`;
const app = () =>
  project({
    "src/App.tsx": ROUTER,
    "src/Nav.tsx": `import { Link } from "react-router-dom";\nexport const Nav = () => <Link to="/plans">Plans</Link>;\n`,
    "src/pages/Home.tsx": `import { Link } from "react-router-dom";\n${page("Home", '<Link to="/plans">See plans</Link>')}`,
    "src/pages/Plans.tsx": page("Plans"),
    "src/pages/Team.tsx": page("Team") + page("Old"),
  });

describe("a page", () => {
  it("goes with its route, its import and its file, and says which pages link to it", async () => {
    const root = app();
    expect(planPageRemoval(root, "/plans", discoverRoutes(root))).toEqual({ file: "src/pages/Plans.tsx", links: ["/"], menu: true });
    expect(await removePage(root, "/plans", discoverRoutes(root))).toEqual(["src/App.tsx", "src/pages/Plans.tsx"]);
    expect(existsSync(path.join(root, "src/pages/Plans.tsx"))).toBe(false);
    expect(read(root, "src/App.tsx")).toBe(
      ROUTER.replace('import { Plans } from "./pages/Plans";\n', "").replace('        <Route path="/plans" element={<Plans />} />\n', ""),
    );
  });

  it("keeps a file another page is in", async () => {
    const root = app();
    expect(await removePage(root, "/old", discoverRoutes(root))).toEqual(["src/App.tsx"]);
    expect(read(root, "src/App.tsx")).toContain('import { Team } from "./pages/Team";');
  });

  it("goes when it is loaded later, inside a Suspense", async () => {
    const root = app();
    const router = ROUTER.replace('import { Plans } from "./pages/Plans";\n', "")
      .replace('import { Nav } from "./Nav";\n', 'import { Nav } from "./Nav";\n\nconst Plans = lazy(() => import("./pages/Plans.js"));\n')
      .replace("import { Route", 'import { lazy, Suspense } from "react";\nimport { Route')
      .replace("element={<Plans />}", "element={<Suspense fallback={<p>Wait</p>}><Plans /></Suspense>}");
    writeFileSync(path.join(root, "src/App.tsx"), router);
    writeFileSync(path.join(root, "src/pages/Plans.tsx"), "export default function Plans() {\n  return <p>Plans</p>;\n}\n");
    expect(planPageRemoval(root, "/plans", discoverRoutes(root))).toMatchObject({ links: ["/"], menu: true });
    expect(await removePage(root, "/plans", discoverRoutes(root))).toEqual(["src/App.tsx", "src/pages/Plans.tsx"]);
    expect(read(root, "src/App.tsx")).not.toMatch(/Plans|lazy|Suspense/);
  });

  it("is taken out of route objects and routes.ts", async () => {
    const objects = project({
      "src/router.tsx": `import { createBrowserRouter } from "react-router-dom";\nimport { lazy } from "react";\nimport Home from "./Home";\nconst Plans = lazy(() => import("./Plans"));\nexport const router = createBrowserRouter([\n  { path: "/", element: <Home /> }, // the start\n  { path: "/plans", element: <Plans /> },\n]);\n`,
      "src/Home.tsx": "export default function Home() {\n  return <p>Hi</p>;\n}\n",
      "src/Plans.tsx": "export default function Plans() {\n  return <p>Plans</p>;\n}\n",
    });
    await removePage(objects, "/plans", discoverRoutes(objects));
    expect(read(objects, "src/router.tsx")).toBe(
      `import { createBrowserRouter } from "react-router-dom";\nimport Home from "./Home";\nexport const router = createBrowserRouter([\n  { path: "/", element: <Home /> }, // the start\n]);\n`,
    );
    expect(existsSync(path.join(objects, "src/Plans.tsx"))).toBe(false);

    const config = project({
      "app/routes.ts": `import { index, route } from "@react-router/dev/routes";\nexport default [index("routes/home.tsx"), route("plans", "routes/plans.tsx")];\n`,
      "app/routes/home.tsx": "export default function Home() {\n  return <p>Hi</p>;\n}\n",
      "app/routes/plans.tsx": "export default function Plans() {\n  return <p>Plans</p>;\n}\n",
    });
    expect(await removePage(config, "/plans", discoverRoutes(config))).toEqual(["app/routes.ts", "app/routes/plans.tsx"]);
    expect(read(config, "app/routes.ts")).toContain('export default [index("routes/home.tsx"),];');
  });

  it("whose file is its route: goes; TanStack's list of routes has to follow, or all is put back", async () => {
    const next = project({
      "package.json": '{"dependencies":{"next":"16"}}',
      "app/page.tsx": "export default () => <p>Hi</p>;\n",
      "app/plans/page.tsx": "export default () => <p>Plans</p>;\n",
    });
    expect(await removePage(next, "/plans", discoverRoutes(next))).toEqual(["app/plans/page.tsx"]);
    const route = (p: string) =>
      `import { createFileRoute } from "@tanstack/react-router";\nexport const Route = createFileRoute("${p}")({ component: () => <p>x</p> });\n`;
    const tree = "import { Route as PlansRouteImport } from './routes/plans'\n";
    const tan = project({ "src/routes/index.tsx": route("/"), "src/routes/plans.tsx": route("/plans"), "src/routeTree.gen.ts": tree });
    await expect(removePage(tan, "/plans", discoverRoutes(tan), 200)).rejects.toThrow(/has to be running/);
    expect(read(tan, "src/routes/plans.tsx")).toBe(route("/plans"));
    setTimeout(() => writeFileSync(path.join(tan, "src/routeTree.gen.ts"), "\n"), 150);
    expect(await removePage(tan, "/plans", discoverRoutes(tan))).toEqual(["src/routes/plans.tsx", "src/routeTree.gen.ts"]);
  });

  it("the first page, one that holds others and one switched by hand stay, with the reason", async () => {
    const root = app();
    await expect(removePage(root, "/", discoverRoutes(root))).rejects.toThrow(/first page/);
    await expect(removePage(root, "/nope", discoverRoutes(root))).rejects.toBeInstanceOf(RemoveError);
    const hand = project({ "src/App.tsx": `export const App = () => (location.pathname === "/plans" ? <p>Plans</p> : <a href="/plans">Plans</a>);\n` });
    await expect(removePage(hand, "/plans", discoverRoutes(hand))).rejects.toThrow(/in the chat/);
    expect(read(root, "src/App.tsx")).toBe(ROUTER);
  });
});

describe("a prototype", () => {
  it("goes with its own screens, not with one another prototype uses", () => {
    const doc = (title: string, screens: string[]) =>
      JSON.stringify({ title, steps: screens.map((s) => ({ id: s, name: s, screen: s })), links: [], pretend: [] });
    const screen = "export default () => <p>x</p>;\n";
    const root = project({
      "inspa/drafts/remind/A.tsx": screen,
      "inspa/drafts/remind/prototype.json": doc("Remind", ["remind", "remind-sent", "shared"]),
      "inspa/drafts/remind-sent/A.tsx": screen,
      "inspa/drafts/shared/A.tsx": screen,
      "inspa/drafts/other/A.tsx": screen,
      "inspa/drafts/other/prototype.json": doc("Other", ["other", "shared"]),
    });
    expect(removePrototype(root, "remind").sort()).toEqual(["inspa/drafts/remind", "inspa/drafts/remind-sent"]);
    expect(existsSync(path.join(root, "inspa/drafts/shared/A.tsx"))).toBe(true);
    expect(() => removePrototype(root, "remind")).toThrow(RemoveError);
  });
});

describe("a component", () => {
  it("goes when nothing uses it", () => {
    const root = project({
      "src/components/Card.tsx": "export function Card() {\n  return <section>Card</section>;\n}\n",
      "src/components/Tag.tsx": "export function Tag() {\n  return <b>Tag</b>;\n}\n",
      "src/Page.tsx": `import { Card } from "./components/Card";\nexport function Page() {\n  return <Card />;\n}\n`,
    });
    expect(() => removeComponent(root, "src/components/Card.tsx#Card")).toThrow("Card is used in 1 place. Take it out of there first.");
    expect(removeComponent(root, "src/components/Tag.tsx#Tag")).toEqual(["src/components/Tag.tsx"]);
  });
});
