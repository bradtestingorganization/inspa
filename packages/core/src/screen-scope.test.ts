// Screen runs (#1138, SR-2): a screen's edit scope on the react-router fixture (SR-7) excludes the router and the layout.
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { routeMatches, screenScope, screenSelectionSrc } from "./screen-scope.js";

const FIXTURE = resolve(__dirname, "../../../e2e/fixtures/react-router-app");
let root = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "inspa-screen-scope-"));
  cpSync(FIXTURE, root, { recursive: true, filter: (src) => !src.includes("node_modules") });
  // A component only the Projects screen uses: an exclusive import, so in scope; and a stylesheet it imports.
  writeFileSync(join(root, "src/screens/ProjectsTable.tsx"), 'import "./ProjectsTable.css";\nexport function ProjectsTable() {\n  return <table />;\n}\n');
  writeFileSync(join(root, "src/screens/ProjectsTable.css"), "table { width: 100%; }\n");
  writeFileSync(
    join(root, "src/screens/ProjectsPage.tsx"),
    'import { Link } from "react-router";\nimport { projects } from "./projects.js";\nimport { ProjectsTable } from "./ProjectsTable.js";\n\nexport function ProjectsPage() {\n  return (\n    <section>\n      <h1>Projects</h1>\n      <ProjectsTable />\n      {projects.map((p) => <Link key={p.id} to={p.id}>{p.name}</Link>)}\n    </section>\n  );\n}\n',
  );
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("screenScope", () => {
  it("scopes a screen to its page and exclusive imports, never App.tsx or the layout", () => {
    const scope = screenScope(root, { route: "/projects" })!;
    expect(scope.page.file).toBe("src/screens/ProjectsPage.tsx");
    expect(scope.own).toEqual(["src/screens/ProjectsPage.tsx", "src/screens/ProjectsTable.tsx"]);
    expect(scope.own).not.toContain("src/App.tsx");
    expect(scope.own).not.toContain("src/layout/Layout.tsx");
    const shared = Object.fromEntries(scope.shared.map((s) => [s.file, s.uses]));
    // The router and the layout (with its Sidebar) stand under all 4 screens; projects.ts is shared with /projects/:id.
    expect(shared["src/App.tsx"]).toBe(4);
    expect(shared["src/layout/Layout.tsx"]).toBe(4);
    expect(shared["src/layout/Sidebar.tsx"]).toBe(4);
    expect(shared["src/screens/projects.ts"]).toBe(2);
    expect(scope.screens).toBe(4);
  });

  it("matches a concrete URL to its dynamic route", () => {
    const scope = screenScope(root, { route: "/projects/orchard" })!;
    expect(scope.pattern).toBe("/projects/:id");
    expect(scope.page.file).toBe("src/screens/ProjectPage.tsx");
    expect(scope.own).toEqual(["src/screens/ProjectPage.tsx"]);
  });

  it("never trusts the client's own list: a hint can only narrow it", () => {
    const scope = screenScope(root, { route: "/projects", own: ["src/App.tsx", "src/layout/Sidebar.tsx", "src/screens/ProjectsPage.tsx"] })!;
    expect(scope.own).toEqual(["src/screens/ProjectsPage.tsx"]);
    expect(scope.shared.map((s) => s.file)).not.toContain("src/screens/ProjectsTable.tsx");
  });

  it("gives no scope for an unknown route or a project with no routes", () => {
    expect(screenScope(root, { route: "/nope" })).toBeUndefined();
    expect(screenScope(join(root, "missing"), { route: "/" })).toBeUndefined();
  });

  it("matches route patterns", () => {
    expect(routeMatches("/projects/:id", "/projects/orchard")).toBe(true);
    expect(routeMatches("/projects/:id", "/projects")).toBe(false);
    expect(routeMatches("/", "/")).toBe(true);
    expect(routeMatches("/docs/*", "/docs/a/b")).toBe(true);
    expect(routeMatches("/projects", "/projects/")).toBe(true);
  });
});

describe("screenSelectionSrc", () => {
  it("anchors a screen run on the page's first element, as a token the server made", () => {
    const scope = screenScope(root, { route: "/projects" })!;
    expect(screenSelectionSrc(root, scope)).toMatch(/^src\/screens\/ProjectsPage\.tsx:7:5#/);
  });
});
