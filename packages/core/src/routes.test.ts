import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  discoverRoutes,
  extractLinks,
  extractRouterRoutes,
  fileRoutePath,
  isNextProject,
  joinRoute,
  labelFromPath,
  nextAppRoutePath,
  nextPagesRoutePath,
  routeScanParses,
  warmRouteScan,
} from "./routes.js";

const EXAMPLE = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));

const dirs: string[] = [];
function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-routes-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("route discovery (#264)", () => {
  it("finds the demo app's pages from its nav links, labelled like the nav", () => {
    const found = discoverRoutes(EXAMPLE);
    expect(found.router).toBe("links");
    expect(found.routes.map((r) => [r.path, r.label])).toEqual([
      ["/customers", "Customers"],
      ["/dashboard", "Dashboard"],
      ["/invoices", "Invoices"],
      ["/settings", "Settings"],
    ]);
    const invoices = found.routes.find((r) => r.path === "/invoices")!;
    expect(invoices).toMatchObject({ dynamic: false, source: "link", file: "src/layout/Sidebar.tsx" });
    expect(invoices.line).toBeGreaterThan(1);
  });

  it("reads react-router <Route> trees (nested, index, dynamic) and labels them from links", () => {
    const root = project({
      "package.json": "{}",
      "src/main.tsx": `
        import { BrowserRouter, Routes, Route, Link } from "react-router-dom";
        export function Root() {
          return (
            <BrowserRouter>
              <nav><Link to="/invoices">All invoices</Link><a href="https://example.com">out</a></nav>
              <Routes>
                <Route path="/" element={<Layout />}>
                  <Route index element={<Home />} />
                  <Route path="invoices" element={<List />}>
                    <Route path=":id" element={<Detail />} />
                  </Route>
                  <Route path="/settings/profile" element={<Profile />} />
                  <Route path="*" element={<NotFound />} />
                </Route>
              </Routes>
            </BrowserRouter>
          );
        }`,
    });
    const found = discoverRoutes(root);
    expect(found.router).toBe("react-router");
    expect(found.routes.map((r) => [r.path, r.label, r.dynamic, r.source])).toEqual([
      ["/", "Home", false, "router"],
      ["/invoices", "All invoices", false, "router"],
      ["/invoices/:id", "Invoices / :id", true, "router"],
      ["/settings/profile", "Settings / Profile", false, "router"],
    ]);
  });

  it("reads createBrowserRouter route objects", () => {
    const routes = extractRouterRoutes(
      `import { createBrowserRouter } from "react-router";
       export const router = createBrowserRouter([
         { path: "/", Component: Root, children: [
           { index: true, Component: Home },
           { path: "customers", Component: Customers, children: [{ path: ":customerId", lazy: () => import("./c") }] },
         ] },
         { path: "/login", element: <Login /> },
       ]);`,
      "src/router.tsx",
    );
    expect([...new Set(routes.map((r) => r.path))]).toEqual(["/", "/customers", "/customers/:customerId", "/login"]);
    expect(routes[0]).toMatchObject({ file: "src/router.tsx", line: 3, source: "router" });
  });

  it("falls back to file routes when there is no router config", () => {
    const root = project({
      "src/pages/index.tsx": "export default () => null;",
      "src/pages/invoices/index.tsx": "export default () => null;",
      "src/pages/invoices/[id].tsx": "export default () => null;",
      "src/pages/(marketing)/about.tsx": "export default () => null;",
      "src/pages/_app.tsx": "export default () => null;",
      "src/pages/invoices/list.test.tsx": "",
    });
    const found = discoverRoutes(root);
    expect(found.router).toBe("file-routes");
    expect(found.routes.map((r) => r.path)).toEqual(["/", "/about", "/invoices", "/invoices/:id"]);
  });

  it("finds the pages an app switches between by hand", () => {
    const root = project({
      "package.json": "{}",
      "src/App.tsx": `export function App() {
        if (window.location.pathname.replace(/\\/+$/, "") === "/slack") return <p>Slack</p>;
        switch (path) { case "/board": return <p>Board</p>; }
        return kind === "/no" ? null : <a href="/">Home</a>;
      }`,
    });
    expect(
      discoverRoutes(root)
        .routes.map((r) => r.path)
        .sort(),
    ).toEqual(["/", "/board", "/slack"]);
  });

  it("finds nothing (gracefully) in an app with no router, pages or links", () => {
    const root = project({
      "package.json": "{}",
      "src/App.tsx": `export function App() { return <main><h1>Hello</h1><a href="https://example.com/x">x</a><a href="//cdn">y</a></main>; }`,
      "src/broken.tsx": "export const = <<<;",
    });
    expect(discoverRoutes(root)).toEqual({ router: "none", routes: [] });
    expect(discoverRoutes(path.join(root, "missing"))).toEqual({ router: "none", routes: [] });
  });

  it("helpers", () => {
    expect(joinRoute("/", "invoices")).toBe("/invoices");
    expect(joinRoute("/invoices", ":id/")).toBe("/invoices/:id");
    expect(joinRoute("/a", "/b")).toBe("/b");
    expect(labelFromPath("/")).toBe("Home");
    expect(labelFromPath("/team-settings/:id")).toBe("Team settings / :id");
    expect(fileRoutePath("invoices.$id.tsx")).toBe("/invoices/:id");
    expect(fileRoutePath("docs/[...slug].tsx")).toBe("/docs/*");
    // #1894: `_index` is its folder's index; a `_` segment is pathless; a `_` file or a pathless folder's `route` is a layout.
    expect(fileRoutePath("_index.tsx")).toBe("/");
    expect(fileRoutePath("_auth.login.tsx")).toBe("/login");
    expect(fileRoutePath("_authenticated/index.tsx")).toBe("/");
    expect(fileRoutePath("_authenticated/tasks/index.tsx")).toBe("/tasks");
    expect(fileRoutePath("index.astro")).toBe("/");
    for (const layout of ["__root.tsx", "_layout.tsx", "_app.tsx", "_auth.tsx", "_authenticated/route.tsx"]) expect(fileRoutePath(layout)).toBeNull();
    expect(extractLinks(`const x = <a href="/billing?tab=1#top">Billing</a>;`, "a.tsx")).toEqual([
      { path: "/billing", label: "Billing", source: "link", file: "a.tsx", line: 1 },
    ]);
  });
});

describe("Next.js route discovery (#1173)", () => {
  const page = "export default function Page() { return null; }";

  it("reads App Router pages: groups dropped, dynamic and catch-all, slots/private/intercepting/route.ts skipped", () => {
    const root = project({
      "package.json": JSON.stringify({ dependencies: { next: "15.0.0", react: "19.0.0" } }),
      "app/layout.tsx": "export default function L({ children }) { return children; }",
      "app/page.tsx": page,
      "app/(marketing)/about/page.tsx": page,
      "app/invoices/page.tsx": page,
      "app/invoices/[id]/page.tsx": page,
      "app/invoices/[id]/loading.tsx": page,
      "app/docs/[...slug]/page.mdx": "# Docs",
      "app/shop/[[...filters]]/page.jsx": page,
      "app/dashboard/@analytics/page.tsx": page,
      "app/dashboard/@analytics/views/page.tsx": page,
      "app/dashboard/page.tsx": page,
      "app/_components/page.tsx": page,
      "app/feed/(.)photo/[id]/page.tsx": page,
      "app/(..)login/page.tsx": page,
      "app/api/hello/route.ts": "export function GET() {}",
      "app/invoices/page.test.tsx": "",
    });
    const found = discoverRoutes(root);
    expect(found.router).toBe("file-routes");
    expect(found.routes.map((r) => [r.path, r.dynamic])).toEqual([
      ["/", false],
      ["/about", false],
      ["/dashboard", false],
      ["/docs/*", true],
      ["/invoices", false],
      ["/invoices/:id", true],
      ["/shop/*", true],
    ]);
    expect(found.routes.find((r) => r.path === "/about")).toMatchObject({
      label: "About",
      source: "file",
      file: "app/(marketing)/about/page.tsx",
      line: 1,
    });
  });

  it("reads the src/app variant (detected from next.config.*), and labels pages from links", () => {
    const root = project({
      "next.config.mjs": "export default {};",
      "src/app/page.tsx": page,
      "src/app/settings/profile/page.tsx": page,
      "src/components/Nav.tsx": `export const Nav = () => <nav><a href="/settings/profile">My profile</a></nav>;`,
    });
    const found = discoverRoutes(root);
    expect(found.router).toBe("file-routes");
    expect(found.routes.map((r) => [r.path, r.label, r.source, r.file])).toEqual([
      ["/", "Home", "file", "src/app/page.tsx"],
      ["/settings/profile", "My profile", "file", "src/app/settings/profile/page.tsx"],
    ]);
  });

  it("reads Pages Router pages: _app/_document/_error and api/ skipped, nested index is the folder", () => {
    const root = project({
      "package.json": JSON.stringify({ devDependencies: { next: "14.2.0" } }),
      "pages/_app.tsx": page,
      "pages/_document.tsx": page,
      "pages/_error.js": page,
      "pages/index.tsx": page,
      "pages/about.js": page,
      "pages/blog/index.tsx": page,
      "pages/blog/[slug].tsx": page,
      "pages/docs/[[...path]].tsx": page,
      "pages/api/users.ts": "export default function handler() {}",
      "pages/api/users/[id].ts": "export default function handler() {}",
      "src/pages/settings/index.tsx": page,
    });
    const found = discoverRoutes(root);
    expect(found.router).toBe("file-routes");
    expect(found.routes.map((r) => r.path)).toEqual(["/", "/about", "/blog", "/blog/:slug", "/docs/*", "/settings"]);
    expect(found.routes.find((r) => r.path === "/blog")).toMatchObject({ file: "pages/blog/index.tsx", line: 1, source: "file" });
  });

  it("leaves non-Next projects unchanged (an app/ folder is not the App Router there)", () => {
    const files = {
      "package.json": JSON.stringify({ dependencies: { react: "19.0.0" } }),
      "app/settings/page.tsx": page,
      "pages/api/x.tsx": page,
      "src/pages/index.tsx": page,
    };
    const root = project(files);
    expect(isNextProject(root)).toBe(false);
    const found = discoverRoutes(root);
    expect(found.router).toBe("file-routes");
    // Generic file-route rules: `pages/api/x.tsx` is a page, `app/` is ignored.
    expect(found.routes.map((r) => r.path)).toEqual(["/", "/api/x"]);
    expect(isNextProject(EXAMPLE)).toBe(false);
  });

  it("helpers", () => {
    expect(nextAppRoutePath("page.tsx")).toBe("/");
    expect(nextAppRoutePath("(shop)/cart/page.ts")).toBe("/cart");
    expect(nextAppRoutePath("blog/[slug]/page.js")).toBe("/blog/:slug");
    expect(nextAppRoutePath("blog/[slug]/layout.tsx")).toBeNull();
    expect(nextAppRoutePath("api/route.ts")).toBeNull();
    expect(nextAppRoutePath("@modal/(.)photo/page.tsx")).toBeNull();
    expect(nextAppRoutePath("(...)login/page.tsx")).toBeNull();
    expect(nextPagesRoutePath("index.tsx")).toBe("/");
    expect(nextPagesRoutePath("a/b/index.mdx")).toBe("/a/b");
    expect(nextPagesRoutePath("[...all].tsx")).toBe("/*");
    expect(nextPagesRoutePath("api/index.ts")).toBeNull();
    expect(nextPagesRoutePath("_error.tsx")).toBeNull();
    expect(nextPagesRoutePath("styles.css")).toBeNull();
  });
});

describe("route scan cache (#1285)", () => {
  const routerApp = () =>
    project({
      "package.json": "{}",
      "src/App.tsx": `import { BrowserRouter, Routes, Route } from "react-router-dom";
        import { Invoices } from "./Invoices";
        export function App() { return <BrowserRouter><Routes><Route path="/invoices" element={<Invoices />} /></Routes></BrowserRouter>; }`,
      "src/Invoices.tsx": `export function Invoices() { return <a href="/customers">Customers</a>; }`,
      "src/Nav.tsx": `export const nav = [{ href: "/reports", label: "Reports" }];`,
    });
  /** Rewrite a file and move its mtime on, so a change is seen even within the same millisecond. */
  const rewrite = (root: string, rel: string, text: string) => {
    const f = path.join(root, rel);
    const before = statSync(f).mtimeMs;
    writeFileSync(f, text);
    const t = new Date(before + 2000);
    utimesSync(f, t, t);
  };

  it("parses each file once; a second discovery re-parses nothing and gives the same routes", () => {
    const root = routerApp();
    const first = discoverRoutes(root);
    const parses = routeScanParses(root);
    expect(parses).toBe(3);
    expect(discoverRoutes(root)).toEqual(first);
    expect(routeScanParses(root)).toBe(parses);
  });

  it("re-parses only a changed file, and sees added and deleted files", () => {
    const root = routerApp();
    discoverRoutes(root);
    const parses = routeScanParses(root);
    rewrite(root, "src/Nav.tsx", `export const nav = [{ href: "/reports", label: "All reports" }, { href: "/team", label: "Team" }];`);
    let found = discoverRoutes(root);
    expect(routeScanParses(root)).toBe(parses + 1);
    expect(found.routes.map((r) => r.path)).toContain("/team");
    expect(found.routes.find((r) => r.path === "/reports")?.label).toBe("All reports");

    writeFileSync(path.join(root, "src/Footer.tsx"), `export const Footer = () => <a href="/help">Help</a>;`);
    rmSync(path.join(root, "src/Nav.tsx"));
    found = discoverRoutes(root);
    expect(routeScanParses(root)).toBe(parses + 2);
    expect(found.routes.map((r) => r.path).sort()).toEqual(["/customers", "/help", "/invoices"]);
  });

  it("a caller changing the result does not change the next one", () => {
    const root = routerApp();
    const first = discoverRoutes(root);
    const copy = JSON.parse(JSON.stringify(first));
    for (const r of first.routes) {
      r.label = "changed";
      if (r.page) r.page.file = "changed.tsx";
      r.layouts?.push("changed.tsx");
    }
    expect(discoverRoutes(root)).toEqual(copy);
  });

  it("an RR 7 routes.ts sees its root layout appear without the routes file changing", () => {
    const root = project({
      "package.json": "{}",
      "app/routes.ts": `import { type RouteConfig, index, route } from "@react-router/dev/routes";
        export default [index("routes/home.tsx"), route("about", "routes/about.tsx")] satisfies RouteConfig;`,
      "app/routes/home.tsx": "export default function Home() { return <h1>Home</h1>; }",
      "app/routes/about.tsx": "export default function About() { return <h1>About</h1>; }",
    });
    const before = discoverRoutes(root).routes.find((r) => r.path === "/about");
    expect(before?.layouts ?? []).not.toContain("app/root.tsx");
    writeFileSync(path.join(root, "app/root.tsx"), "export default function Root() { return <main />; }");
    const after = discoverRoutes(root).routes.find((r) => r.path === "/about");
    expect(after?.layouts ?? []).toContain("app/root.tsx");
  });

  it("warmRouteScan fills the cache in slices; discovery then parses nothing and matches a cold one", async () => {
    const files: Record<string, string> = { "package.json": "{}" };
    for (let i = 0; i < 60; i++) files[`src/screens/Screen${i}.tsx`] = `export const S${i} = () => <a href="/s${i}">Screen ${i}</a>;`;
    const root = project(files);
    let ticks = 0;
    const tick = setInterval(() => ticks++, 0);
    await warmRouteScan(root, 0);
    clearInterval(tick);
    expect(ticks).toBeGreaterThan(0);
    const parses = routeScanParses(root);
    expect(parses).toBe(60);
    const warm = discoverRoutes(root);
    expect(routeScanParses(root)).toBe(parses);
    expect(warm.routes).toHaveLength(60);
    await expect(warmRouteScan(path.join(root, "missing"))).resolves.toBeUndefined();
  });
});
