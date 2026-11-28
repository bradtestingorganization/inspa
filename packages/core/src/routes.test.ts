import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
