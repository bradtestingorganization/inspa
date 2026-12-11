import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addRouteDeclaration, checkRoutePath, planRouteDeclaration, RouteWireError } from "./route-wire.js";
import { discoverRoutes } from "./routes.js";

const dirs: string[] = [];
function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-route-wire-"));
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

const read = (root: string, f: string) => readFileSync(path.join(root, f), "utf8");
const pricing = { "src/pages/Pricing.tsx": "export function Pricing() {\n  return <h1>Pricing</h1>;\n}\n" };
const found = (root: string, p: string) => discoverRoutes(root).routes.find((r) => r.path === p);
const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof RouteWireError) return e.reason;
    throw e;
  }
  return "no refusal";
};

// Written the way Prettier's defaults print them, so the expected output is Prettier-stable too.
const JSX_APP = `import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Layout } from "./Layout";
import { Invoices } from "./pages/Invoices";
import NotFound from "./pages/NotFound";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Layout />}>
          <Route path="invoices" element={<Invoices />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
`;
const JSX_FILES = {
  "src/App.tsx": JSX_APP,
  "src/Layout.tsx": "export function Layout() {\n  return null;\n}\n",
  "src/pages/Invoices.tsx": "export function Invoices() {\n  return null;\n}\n",
  "src/pages/NotFound.tsx": "export default function NotFound() {\n  return null;\n}\n",
  ...pricing,
};

describe("addRouteDeclaration: react-router JSX (SR-5)", () => {
  it("adds a <Route> beside its siblings (before the catch-all) and the import, and discovery reads it back with its page", () => {
    const root = project(JSX_FILES);
    expect(addRouteDeclaration(root, "/pricing", "src/pages/Pricing.tsx", "Pricing")).toEqual({ router: "react-router", changed: true, file: "src/App.tsx" });
    expect(read(root, "src/App.tsx")).toBe(
      JSX_APP.replace(
        'import NotFound from "./pages/NotFound";',
        'import NotFound from "./pages/NotFound";\nimport { Pricing } from "./pages/Pricing";',
      ).replace(
        '          <Route path="invoices" element={<Invoices />} />\n',
        '          <Route path="invoices" element={<Invoices />} />\n          <Route path="pricing" element={<Pricing />} />\n',
      ),
    );
    expect(found(root, "/pricing")?.page).toMatchObject({ file: "src/pages/Pricing.tsx", component: "Pricing" });
    expect(found(root, "/pricing")?.layouts).toEqual(["src/Layout.tsx"]);
  });

  it("uses a default import when the page has only a default export, and a nested path relative to its parent", () => {
    const root = project({
      ...JSX_FILES,
      "src/App.tsx": JSX_APP.replace(
        '<Route path="invoices" element={<Invoices />} />',
        '<Route path="invoices" element={<Invoices />}>\n            <Route path=":id" element={<Invoices />} />\n          </Route>',
      ),
      "src/pages/InvoiceNew.tsx": "export default function InvoiceNew() {\n  return null;\n}\n",
    });
    addRouteDeclaration(root, "/invoices/new", "src/pages/InvoiceNew.tsx", "InvoiceNew");
    const text = read(root, "src/App.tsx");
    expect(text).toContain('import InvoiceNew from "./pages/InvoiceNew";');
    expect(text).toContain(
      '            <Route path=":id" element={<Invoices />} />\n            <Route path="new" element={<InvoiceNew />} />\n          </Route>',
    );
    expect(found(root, "/invoices/new")?.page?.file).toBe("src/pages/InvoiceNew.tsx");
  });

  it("writes absolute paths when the siblings do, and breaks attributes one per line past printWidth", () => {
    const app = `import { Route, Routes } from "react-router-dom";
import { Invoices } from "./pages/Invoices";

export const App = () => (
  <Routes>
    <Route path="/invoices" element={<Invoices />} />
  </Routes>
);
`;
    const root = project({
      ...JSX_FILES,
      "src/App.tsx": app,
      "src/pages/AVeryLongNamedSettingsAndPreferences.tsx": "export function AVeryLongNamedSettingsAndPreferences() {\n  return null;\n}\n",
    });
    addRouteDeclaration(root, "/pricing", "src/pages/Pricing.tsx", "Pricing");
    expect(read(root, "src/App.tsx")).toContain('    <Route path="/invoices" element={<Invoices />} />\n    <Route path="/pricing" element={<Pricing />} />\n');
    addRouteDeclaration(root, "/settings/preferences", "src/pages/AVeryLongNamedSettingsAndPreferences.tsx", "AVeryLongNamedSettingsAndPreferences");
    expect(read(root, "src/App.tsx")).toContain(
      '    <Route\n      path="/settings/preferences"\n      element={<AVeryLongNamedSettingsAndPreferences />}\n    />\n  </Routes>',
    );
    expect(found(root, "/settings/preferences")?.page?.file).toBe("src/pages/AVeryLongNamedSettingsAndPreferences.tsx");
  });
});

const OBJ_APP = `import { createBrowserRouter } from "react-router-dom";
import { Root } from "./Root";
import { Invoices } from "./pages/Invoices";

export const router = createBrowserRouter([
  {
    path: "/",
    element: <Root />,
    children: [
      { index: true, element: <Invoices /> },
      { path: "invoices", element: <Invoices /> },
    ],
  },
]);
`;

describe("addRouteDeclaration: react-router route objects (SR-5)", () => {
  it("adds an entry to the children array, keeping its trailing comma, and the import", () => {
    const root = project({
      "src/router.tsx": OBJ_APP,
      "src/Root.tsx": "export function Root() {\n  return null;\n}\n",
      "src/pages/Invoices.tsx": "export function Invoices() {\n  return null;\n}\n",
      ...pricing,
    });
    addRouteDeclaration(root, "/pricing", "src/pages/Pricing.tsx", "Pricing");
    expect(read(root, "src/router.tsx")).toBe(
      OBJ_APP.replace(
        'import { Invoices } from "./pages/Invoices";',
        'import { Invoices } from "./pages/Invoices";\nimport { Pricing } from "./pages/Pricing";',
      ).replace(
        '      { path: "invoices", element: <Invoices /> },\n',
        '      { path: "invoices", element: <Invoices /> },\n      { path: "pricing", element: <Pricing /> },\n',
      ),
    );
    expect(found(root, "/pricing")?.page).toMatchObject({ file: "src/pages/Pricing.tsx", component: "Pricing" });
  });

  it("mirrors multi-line entries, a missing trailing comma, and Component in a .ts router", () => {
    const app = `import { createBrowserRouter } from "react-router";
import { Invoices } from "./pages/Invoices";

export const router = createBrowserRouter([
  {
    path: "/invoices",
    Component: Invoices
  }
]);
`;
    const root = project({ "src/router.ts": app, "src/pages/Invoices.tsx": "export function Invoices() {\n  return null;\n}\n", ...pricing });
    addRouteDeclaration(root, "/pricing", "src/pages/Pricing.tsx", "Pricing");
    expect(read(root, "src/router.ts")).toContain('    Component: Invoices\n  },\n  {\n    path: "/pricing",\n    Component: Pricing\n  }\n]);');
    expect(found(root, "/pricing")?.page?.file).toBe("src/pages/Pricing.tsx");
  });
});

const RR7_CONFIG = `import { type RouteConfig, index, layout, route } from "@react-router/dev/routes";

export default [
  layout("routes/shell.tsx", [
    index("routes/home.tsx"),
    route("invoices", "routes/invoices.tsx"),
  ]),
] satisfies RouteConfig;
`;

describe("addRouteDeclaration: React Router 7 routes.ts (SR-5)", () => {
  it("adds a route() entry inside the layout with the module path relative to app/, no import", () => {
    const root = project({
      "app/routes.ts": RR7_CONFIG,
      "app/root.tsx": "export default function Root() {\n  return null;\n}\n",
      "app/routes/shell.tsx": "export default function Shell() {\n  return null;\n}\n",
      "app/routes/home.tsx": "export default function Home() {\n  return null;\n}\n",
      "app/routes/invoices.tsx": "export default function Invoices() {\n  return null;\n}\n",
      "app/routes/pricing.tsx": "export default function Pricing() {\n  return null;\n}\n",
    });
    addRouteDeclaration(root, "/pricing", "app/routes/pricing.tsx", "Pricing");
    expect(read(root, "app/routes.ts")).toBe(
      RR7_CONFIG.replace(
        '    route("invoices", "routes/invoices.tsx"),\n',
        '    route("invoices", "routes/invoices.tsx"),\n    route("pricing", "routes/pricing.tsx"),\n',
      ),
    );
    expect(found(root, "/pricing")).toMatchObject({ page: { file: "app/routes/pricing.tsx" }, layouts: ["app/root.tsx", "app/routes/shell.tsx"] });
  });
});

describe("addRouteDeclaration: file routers and refusals (SR-5)", () => {
  it("is a no-op for a file router whose page file is already the route", () => {
    const root = project({
      "src/pages/index.tsx": "export default function Home() {\n  return null;\n}\n",
      "src/pages/pricing.tsx": "export default function Pricing() {\n  return null;\n}\n",
    });
    expect(addRouteDeclaration(root, "/pricing", "src/pages/pricing.tsx", "Pricing")).toEqual({ router: "file-routes", changed: false });
    expect(found(root, "/pricing")?.page?.file).toBe("src/pages/pricing.tsx");
  });

  it("refuses a duplicate (same pattern, any param name), leaving the file as it was", () => {
    const root = project({
      ...JSX_FILES,
      "src/App.tsx": JSX_APP.replace('<Route path="*"', '<Route path="invoices/:id" element={<Invoices />} />\n          <Route path="*"'),
    });
    const before = read(root, "src/App.tsx");
    expect(reason(() => addRouteDeclaration(root, "/invoices", "src/pages/Pricing.tsx", "Pricing"))).toBe("duplicate");
    expect(reason(() => addRouteDeclaration(root, "/invoices/:invoiceId", "src/pages/Pricing.tsx", "Pricing"))).toBe("duplicate");
    expect(read(root, "src/App.tsx")).toBe(before);
  });

  it("refuses unnamed dynamic segments and bad paths", () => {
    for (const p of ["/invoices/:", "/invoices/*", "/invoices/[id]", "/invoices/$"]) expect(reason(() => checkRoutePath(p))).toBe("unnamed-param");
    for (const p of ["pricing", "/a//b", "/a b", "/a?b"]) expect(reason(() => checkRoutePath(p))).toBe("invalid");
    expect(checkRoutePath("/invoices/:id/")).toBe("/invoices/:id");
    const root = project(JSX_FILES);
    expect(reason(() => addRouteDeclaration(root, "/invoices/:", "src/pages/Pricing.tsx", "Pricing"))).toBe("unnamed-param");
    expect(read(root, "src/App.tsx")).toBe(JSX_APP);
  });

  it("refuses a hand-rolled router (links only) instead of guessing", () => {
    const root = project({
      "src/App.tsx": `import { useState } from "react";\nexport function App() {\n  const [path] = useState(location.pathname);\n  return <nav><a href="/invoices">Invoices</a></nav>;\n}\n`,
      "src/views/Pricing.tsx": pricing["src/pages/Pricing.tsx"],
    });
    const before = read(root, "src/App.tsx");
    expect(discoverRoutes(root).router).toBe("links");
    expect(reason(() => addRouteDeclaration(root, "/pricing", "src/views/Pricing.tsx", "Pricing"))).toBe("no-router");
    expect(read(root, "src/App.tsx")).toBe(before);
  });

  it("refuses unusual structure: routes in two files, routes sharing a line, a page with no such export, a taken name, a path outside the project", () => {
    const two = project({
      ...JSX_FILES,
      "src/admin.tsx": 'import { Route } from "react-router-dom";\nexport const admin = <Route path="/admin" element={null} />;\n',
    });
    expect(reason(() => addRouteDeclaration(two, "/pricing", "src/pages/Pricing.tsx", "Pricing"))).toBe("unsupported");
    const oneLine = project({
      ...JSX_FILES,
      "src/App.tsx":
        'import { Route, Routes } from "react-router-dom";\nimport { Invoices } from "./pages/Invoices";\nexport const App = () => <Routes><Route path="/invoices" element={<Invoices />} /></Routes>;\n',
    });
    expect(reason(() => addRouteDeclaration(oneLine, "/pricing", "src/pages/Pricing.tsx", "Pricing"))).toBe("unsupported");
    const root = project({ ...JSX_FILES, "src/pages/Empty.tsx": "export const x = 1;\n" });
    expect(reason(() => addRouteDeclaration(root, "/empty", "src/pages/Empty.tsx", "Empty"))).toBe("no-export");
    expect(reason(() => addRouteDeclaration(root, "/layout2", "src/pages/Pricing.tsx", "Layout"))).toBe("name-taken");
    expect(reason(() => addRouteDeclaration(root, "/x", "../outside.tsx", "X"))).toBe("invalid");
    expect(reason(() => addRouteDeclaration(root, "/x", "src/pages/Missing.tsx", "X"))).toBe("invalid");
    expect(read(root, "src/App.tsx")).toBe(JSX_APP);
  });

  it("plans without writing", () => {
    const root = project(JSX_FILES);
    const plan = planRouteDeclaration(root, "/pricing", "src/pages/Pricing.tsx", "Pricing");
    expect(plan.before).toBe(JSX_APP);
    expect(plan.after).toContain('<Route path="pricing" element={<Pricing />} />');
    expect(read(root, "src/App.tsx")).toBe(JSX_APP);
  });
});
