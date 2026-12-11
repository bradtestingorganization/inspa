import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { discoverRoutes } from "./routes.js";

const EXAMPLE = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));

const dirs: string[] = [];
function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-route-pages-"));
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

const byPath = (root: string) => Object.fromEntries(discoverRoutes(root).routes.map((r) => [r.path, r]));

describe("route → page resolution (SR-1, #1136)", () => {
  it("react-router JSX: default and named imports, tsconfig aliases, same-file components, layouts", () => {
    const root = project({
      "tsconfig.json": `{ /* comment */ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"], "~settings": ["src/pages/settings/Settings.tsx"] } } }`,
      "src/App.tsx": [
        `import { BrowserRouter, Routes, Route } from "react-router-dom";`,
        `import Shell from "./layout/Shell";`,
        `import Invoices from "./pages/Invoices";`,
        `import { InvoiceDetail } from "./pages/InvoiceDetail.js";`,
        `import { Customers as CustomersPage } from "@/pages/Customers";`,
        `import Settings from "~settings";`,
        `function NotFound() { return <p>Nope</p>; }`,
        `export const App = () => (`,
        `  <BrowserRouter><Routes>`,
        `    <Route element={<Shell />}>`,
        `      <Route path="/invoices" element={<Invoices />} />`,
        `      <Route path="/invoices/:id" element={<InvoiceDetail />} />`,
        `      <Route path="/customers" element={<CustomersPage />} />`,
        `      <Route path="/settings" element={<Settings />} />`,
        `    </Route>`,
        `    <Route path="/404" element={<NotFound />} />`,
        `    <Route path="/dynamic" element={pick()} />`,
        `  </Routes></BrowserRouter>`,
        `);`,
      ].join("\n"),
      "src/layout/Shell.tsx": `export default function Shell() { return <main />; }`,
      "src/pages/Invoices.tsx": `import x from "y";\n\nexport default function Invoices() { return <div />; }`,
      "src/pages/InvoiceDetail.tsx": `export function InvoiceDetail() { return <div />; }`,
      "src/pages/Customers.tsx": `\nexport const Customers = () => <div />;`,
      "src/pages/settings/Settings.tsx": `function Settings() { return <div />; }\nexport default Settings;`,
    });
    const r = byPath(root);
    expect(discoverRoutes(root).router).toBe("react-router");
    expect(r["/invoices"]!.page).toEqual({ file: "src/pages/Invoices.tsx", line: 3, component: "Invoices" });
    expect(r["/invoices"]!.layouts).toEqual(["src/layout/Shell.tsx"]);
    expect(r["/invoices/:id"]!.page).toEqual({ file: "src/pages/InvoiceDetail.tsx", line: 1, component: "InvoiceDetail" });
    expect(r["/customers"]!.page).toEqual({ file: "src/pages/Customers.tsx", line: 2, component: "Customers" });
    expect(r["/settings"]!.page).toEqual({ file: "src/pages/settings/Settings.tsx", line: 1, component: "Settings" });
    expect(r["/404"]!.page).toEqual({ file: "src/App.tsx", line: 7, component: "NotFound" });
    expect(r["/invoices"]!.line).toBe(11);
    expect(r["/404"]!.layouts).toBeUndefined();
    expect(r["/dynamic"]!.page).toBeUndefined();
    expect(r["/invoices"]!.file).toBe("src/App.tsx"); // the declaration is unchanged
  });

  it("react-router objects: element, Component, lazy import and lazy { Component }", () => {
    const root = project({
      "src/router.tsx": [
        `import { createBrowserRouter } from "react-router";`,
        `import Root from "./Root";`,
        `import { Home } from "./pages/Home";`,
        `import About from "./pages/About";`,
        `export const router = createBrowserRouter([`,
        `  { path: "/", Component: Root, children: [`,
        `    { index: true, element: <Home /> },`,
        `    { path: "about", Component: About },`,
        `    { path: "reports", lazy: () => import("./pages/Reports") },`,
        `    { path: "team", lazy: { Component: About } },`,
        `  ] },`,
        `]);`,
      ].join("\n"),
      "src/Root.tsx": `export default function Root() { return null; }`,
      "src/pages/Home.tsx": `export function Home() { return null; }`,
      "src/pages/About.tsx": `export default function About() { return null; }`,
      "src/pages/Reports.tsx": `export async function loader() {}\nexport function Component() { return null; }`,
    });
    const r = byPath(root);
    // `/` is the layout route and its index child: the page is Home, never the shell.
    expect(r["/"]!.page).toEqual({ file: "src/pages/Home.tsx", line: 1, component: "Home" });
    expect(r["/"]!.layouts).toEqual(["src/Root.tsx"]);
    expect(r["/"]!.line).toBe(6); // declaration: the first route with that path
    expect(r["/about"]!.page).toEqual({ file: "src/pages/About.tsx", line: 1, component: "About" });
    expect(r["/about"]!.layouts).toEqual(["src/Root.tsx"]);
    expect(r["/reports"]!.page?.file).toBe("src/pages/Reports.tsx");
    expect(r["/team"]!.page?.file).toBe("src/pages/About.tsx");
  });

  it("follows one hop of re-export or barrel, and no more", () => {
    const root = project({
      "src/App.tsx": [
        `import { Routes, Route } from "react-router-dom";`,
        `import { Billing, Deep } from "./pages";`,
        `export default () => <Routes><Route path="/billing" element={<Billing />} /><Route path="/deep" element={<Deep />} /></Routes>;`,
      ].join("\n"),
      "src/pages/index.ts": `export { Billing } from "./Billing";\nexport * from "./more";`,
      "src/pages/Billing.tsx": `export function Billing() { return null; }`,
      "src/pages/more.ts": `export { Deep } from "./deep/Deep";`,
      "src/pages/deep/Deep.tsx": `export function Deep() { return null; }`,
    });
    const r = byPath(root);
    expect(r["/billing"]!.page).toEqual({ file: "src/pages/Billing.tsx", line: 1, component: "Billing" });
    expect(r["/deep"]!.page).toBeUndefined(); // two hops: left unset
  });

  it("Next App Router: page.tsx with its ancestor layouts, outer first", () => {
    const root = project({
      "next.config.js": "module.exports = {};",
      "app/layout.tsx": "export default function L({ children }) { return children; }",
      "app/page.tsx": "export default function Home() {}",
      "app/(shop)/layout.tsx": "export default function S({ children }) { return children; }",
      "app/(shop)/cart/page.tsx": "export default function Cart() {}",
    });
    const r = byPath(root);
    expect(r["/"]!.page).toEqual({ file: "app/page.tsx", line: 1 });
    expect(r["/"]!.layouts).toEqual(["app/layout.tsx"]);
    expect(r["/cart"]!.page).toEqual({ file: "app/(shop)/cart/page.tsx", line: 1 });
    expect(r["/cart"]!.layouts).toEqual(["app/layout.tsx", "app/(shop)/layout.tsx"]);
  });

  it("Next Pages Router: the page file, wrapped by _app", () => {
    const root = project({
      "package.json": JSON.stringify({ dependencies: { next: "15" } }),
      "pages/_app.tsx": "export default function App() {}",
      "pages/blog/[slug].tsx": "export default function Post() {}",
    });
    const r = byPath(root);
    expect(r["/blog/:slug"]!.page).toEqual({ file: "pages/blog/[slug].tsx", line: 1 });
    expect(r["/blog/:slug"]!.layouts).toEqual(["pages/_app.tsx"]);
  });

  it("TanStack file routes: the route file, wrapped by __root", () => {
    const root = project({
      "src/routes/__root.tsx": "export const Route = createRootRoute({});",
      "src/routes/index.tsx": "export const Route = createFileRoute('/')({});",
      "src/routes/posts/$postId.tsx": "export const Route = createFileRoute('/posts/$postId')({});",
    });
    const r = byPath(root);
    expect(r["/posts/:postId"]!.page).toEqual({ file: "src/routes/posts/$postId.tsx", line: 1 });
    expect(r["/posts/:postId"]!.layouts).toEqual(["src/routes/__root.tsx"]);
    expect(r["/"]!.layouts).toEqual(["src/routes/__root.tsx"]);
  });

  it("React Router 7 app/routes.ts: route, index, layout and prefix", () => {
    const root = project({
      "app/routes.ts": [
        `import { type RouteConfig, index, layout, prefix, route } from "@react-router/dev/routes";`,
        `export default [`,
        `  index("routes/home.tsx"),`,
        `  route("about", "routes/about.tsx"),`,
        `  layout("routes/shell.tsx", [`,
        `    route("invoices", "routes/invoices.tsx", [index("routes/invoices-list.tsx"), route(":id", "routes/invoice.tsx")]),`,
        `    ...prefix("admin", [route("users", "routes/admin/users.tsx")]),`,
        `  ]),`,
        `] satisfies RouteConfig;`,
      ].join("\n"),
      "app/routes/home.tsx": "export default function Home() {}",
      "app/root.tsx": "export default function Root() {}",
    });
    const found = discoverRoutes(root);
    expect(found.router).toBe("react-router");
    const r = byPath(root);
    expect(r["/"]!.page).toEqual({ file: "app/routes/home.tsx", line: 1 });
    expect(r["/"]!.layouts).toEqual(["app/root.tsx"]);
    expect(r["/about"]!.page?.file).toBe("app/routes/about.tsx");
    // `/invoices` is a layout route with an index child: the index is the page.
    expect(r["/invoices"]!.page?.file).toBe("app/routes/invoices-list.tsx");
    expect(r["/invoices"]!.layouts).toEqual(["app/root.tsx", "app/routes/shell.tsx", "app/routes/invoices.tsx"]);
    expect(r["/invoices/:id"]!.page?.file).toBe("app/routes/invoice.tsx");
    expect(r["/invoices/:id"]!.layouts).toEqual(["app/root.tsx", "app/routes/shell.tsx", "app/routes/invoices.tsx"]);
    expect(r["/admin/users"]!.page?.file).toBe("app/routes/admin/users.tsx");
    expect(r["/admin/users"]!.file).toBe("app/routes.ts");
  });

  it("TanStack code routes: createRoute({ component }) with parent layouts", () => {
    const root = project({
      "src/router.tsx": [
        `import { createRootRoute, createRoute, createRouter } from "@tanstack/react-router";`,
        `import { Shell } from "./Shell";`,
        `import Posts from "./pages/Posts";`,
        `const rootRoute = createRootRoute({ component: Shell });`,
        `const postsRoute = createRoute({ getParentRoute: () => rootRoute, path: "posts", component: Posts });`,
        `const postRoute = createRoute({ getParentRoute: () => postsRoute, path: "$postId", component: PostPage });`,
        `function PostPage() { return null; }`,
        `export const router = createRouter({ routeTree: rootRoute.addChildren([postsRoute.addChildren([postRoute])]) });`,
      ].join("\n"),
      "src/Shell.tsx": "export function Shell() { return null; }",
      "src/pages/Posts.tsx": "export default function Posts() { return null; }",
    });
    const r = byPath(root);
    expect(r["/posts"]!.page).toEqual({ file: "src/pages/Posts.tsx", line: 1, component: "Posts" });
    expect(r["/posts"]!.layouts).toEqual(["src/Shell.tsx"]);
    expect(r["/posts/:postId"]!.page).toEqual({ file: "src/router.tsx", line: 7, component: "PostPage" });
    expect(r["/posts/:postId"]!.layouts).toEqual(["src/Shell.tsx", "src/pages/Posts.tsx"]);
  });

  it("leaves page unset where nothing resolves, and ledgerly's links-only result is unchanged", () => {
    const found = discoverRoutes(EXAMPLE);
    expect(found.router).toBe("links");
    for (const r of found.routes) {
      expect(r.page).toBeUndefined();
      expect(r.layouts).toBeUndefined();
    }
    const root = project({
      "src/App.tsx": [
        `import { Routes, Route } from "react-router-dom";`,
        `import Missing from "./nope";`,
        `import Pkg from "some-package";`,
        `export default () => <Routes><Route path="/a" element={<Missing />} /><Route path="/b" element={<Pkg />} /></Routes>;`,
      ].join("\n"),
    });
    const r = byPath(root);
    expect(r["/a"]!.page).toBeUndefined();
    expect(r["/b"]!.page).toBeUndefined();
  });
});
