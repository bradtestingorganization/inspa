import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { discoverRoutes } from "../routes.js";
import { changedParts, changedSelectors, lockAround, onOtherPages, partAt, partsToAsk, saysEverywhere } from "./shared-parts.js";

let root: string;
const FILES: Record<string, string> = {
  "package.json": '{ "dependencies": { "@tanstack/react-router": "1" } }',
  "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } } }',
  "src/routes/__root.tsx": `import { createRootRoute, Outlet } from "@tanstack/react-router";\nexport const Route = createRootRoute({ component: () => <Outlet /> });\n`,
  "src/routes/(auth)/sign-in.tsx": `import { createFileRoute } from "@tanstack/react-router";\nimport { SignIn } from "@/features/sign-in";\nexport const Route = createFileRoute("/(auth)/sign-in")({ component: SignIn });\n`,
  "src/routes/_in/route.tsx": `import { createFileRoute } from "@tanstack/react-router";\nimport { Shell } from "@/layout/Shell";\nexport const Route = createFileRoute("/_in")({ component: Shell });\n`,
  "src/routes/_in/tasks.tsx": `import { createFileRoute } from "@tanstack/react-router";\nimport { Tasks } from "@/features/Tasks";\nexport const Route = createFileRoute("/_in/tasks")({ component: Tasks });\n`,
  "src/routes/_in/users.tsx": `import { createFileRoute } from "@tanstack/react-router";\nimport { Users } from "@/features/Users";\nexport const Route = createFileRoute("/_in/users")({ component: Users });\n`,
  "src/layout/Shell.tsx": `import { links } from "./nav-links";\nexport function Shell() {\n  return <nav>{links.map((l) => <NavItem key={l} name={l} />)}</nav>;\n}\nfunction NavItem({ name }: { name: string }) {\n  return <a className="nav-item">{name}</a>;\n}\n`,
  "src/layout/nav-links.ts": `export const links = ["Tasks", "Users"];\n`,
  "src/ui/Button.tsx": `import "./Button.css";\nconst kinds = {\n  variants: {\n    variant: { main: "a" },\n  },\n};\nexport function Button() {\n  return <button className="btn">{kinds.variants.variant.main}</button>;\n}\n`,
  "src/ui/Button.css": `.btn {\n  color: red;\n}\n:root {\n  --ink: black;\n}\n`,
  "src/features/sign-in.tsx": `import { Button } from "@/ui/Button";\nexport function SignIn() {\n  return <Button />;\n}\n`,
  "src/features/Tasks.tsx": `import { Button } from "@/ui/Button";\nexport function Tasks() {\n  return <main><Row /><Button /></main>;\n}\nfunction Row() {\n  return <p>one</p>;\n}\n`,
  "src/features/Users.tsx": `import { Roster } from "./Roster";\nexport function Users({ busy }: { busy: boolean }) {\n  if (busy) return <Roster busy />;\n  return (\n    <Roster />\n  );\n}\nexport function UsersLoading() {\n  return <Roster busy />;\n}\n`,
  "src/features/Roster.tsx": `export function Roster() {\n  return <main>users</main>;\n}\n`,
};
const at = (file: string, line: number) => [{ file, diff: `@@ -${line} +${line} @@\n-was\n+is` }];
const names = (file: string, line: number) => changedParts(root, at(file, line)).map((p) => [p.name, p.places, p.pages]);

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-shared-"));
  for (const [f, text] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), text);
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("lockAround", () => {
  it("covers what is inside the locked element, also in components only it draws, and leaves shared ones free", () => {
    const tasks = "src/features/Tasks.tsx:3";
    expect(lockAround(root, [tasks], "src/features/Tasks.tsx:3:16")).toBe(tasks);
    expect(lockAround(root, [tasks], "src/features/Tasks.tsx:6:10")).toBe(tasks); // Row, drawn in it alone
    expect(lockAround(root, [tasks], "src/ui/Button.tsx:8:10")).toBeNull(); // also on the sign-in page
    expect(lockAround(root, [tasks], "src/features/Roster.tsx:2:10")).toBeNull();
    expect(lockAround(root, [tasks, "src/features/sign-in.tsx:3"], "src/ui/Button.tsx:8:10")).not.toBeNull(); // everywhere it is drawn
    // A page locked from its menu: the line its component is declared on.
    const page = discoverRoutes(root).routes.find((r) => r.path === "/tasks")!.page!;
    expect(lockAround(root, [`${page.file}:${page.line}`], "src/features/Tasks.tsx:6:10")).toBe("src/features/Tasks.tsx:2");
    expect(lockAround(root, [], "src/features/Tasks.tsx:3")).toBeNull();
    expect(lockAround(root, [tasks], "not a place")).toBeNull();
  });
});

describe("changedParts", () => {
  it("counts the places and pages of a component, through feature folders and layouts", () => {
    expect(names("src/ui/Button.tsx", 8)).toEqual([["Button", 2, ["/sign-in", "/tasks"]]]);
    expect(names("src/layout/Shell.tsx", 6)).toEqual([["NavItem", 1, ["/tasks", "/users"]]]);
    expect(names("src/features/Tasks.tsx", 6)).toEqual([["Row", 1, ["/tasks"]]]);
  });
  it("counts a page drawn whole for each of its states as one place", () => {
    expect(names("src/features/Roster.tsx", 2)).toEqual([["Roster", 1, ["/users"]]]);
  });
  it("follows a stylesheet's rule and a plain list to what shows them", () => {
    expect(names("src/ui/Button.css", 2)).toEqual([["Button", 2, ["/sign-in", "/tasks"]]]);
    expect(names("src/ui/Button.css", 5)[0]![2]).toEqual(["/sign-in", "/tasks", "/users"]);
    expect(names("src/layout/nav-links.ts", 1)).toEqual([["Nav links", 1, ["/tasks", "/users"]]]);
  });
  it("leaves out a token that was not there before, and keeps one that is redefined", () => {
    const added = (line: number) => changedParts(root, [{ file: "src/ui/Button.css", diff: `@@ -${line - 1},0 +${line} @@\n+x` }]);
    expect(added(5)).toEqual([]);
    expect(added(2)).toHaveLength(1);
    expect(names("src/ui/Button.css", 5)).toHaveLength(1);
  });
  it("leaves out new files and another kind added to a component", () => {
    expect(changedParts(root, [{ file: "src/ui/Button.tsx", diff: "@@ -0,0 +1,5 @@\n+a" }])).toEqual([]);
    expect(changedParts(root, [{ file: "src/ui/Button.tsx", diff: "@@ -3,0 +4 @@\n+x" }])).toEqual([]);
  });
});

describe("what is asked about", () => {
  it("asks for a picked element used twice, and for a page only when other pages show it", () => {
    const [button] = changedParts(root, at("src/ui/Button.tsx", 8));
    const [row] = changedParts(root, at("src/features/Tasks.tsx", 6));
    expect(partsToAsk([button!, row!], { route: "/tasks", element: true })).toEqual([button]);
    expect(partsToAsk([button!, row!], { route: "/tasks?tab=1", element: false })).toEqual([button]);
    expect(partsToAsk([{ name: "Cell", file: "a", places: 4, pages: ["/tasks"] }], { route: "/tasks", element: false })).toEqual([]);
    expect(onOtherPages({ pages: ["/tasks/:id"] }, "/tasks/7")).toBe(false);
  });
  it("doesn't ask when the words say everywhere", () => {
    for (const s of ["make buttons round everywhere", "On every page, hide the logo", "use blue across the app"]) expect(saysEverywhere(s)).toBe(true);
    for (const s of ["make this bigger", "show every invoice", "Bigger\n\nScreen: every page"]) expect(saysEverywhere(s)).toBe(false);
  });
});

it("finds the part a line belongs to", () => {
  expect(partAt(root, "src/layout/Shell.tsx", 6)).toMatchObject({ name: "NavItem", places: 1, pages: ["/tasks", "/users"] });
  expect(partAt(root, "src/layout/Shell.tsx", 1)).toBeUndefined();
});

it("a page picked by a hand-written router is on its own route only", () => {
  const ledgerly = fileURLToPath(new URL("../../../../examples/ledgerly/", import.meta.url));
  expect(partAt(ledgerly, "src/dashboard/DashboardPage.tsx", 12)).toMatchObject({ name: "DashboardPage", pages: ["/dashboard"] });
  expect(partAt(ledgerly, "src/layout/PageHeader.tsx", 12)?.pages.length).toBeGreaterThan(1);
});

it("reads the rule a changed line of css is in, through a media query", () => {
  const css = ".a {\n  color: red;\n}\n@media (min-width: 1px) {\n  .b .c {\n    gap: 0;\n  }\n}\n";
  expect(changedSelectors(css, [2, 6])).toEqual([".a", ".b .c"]);
});

it("keeps a page written beside the routes to its own route, with the parts it draws", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-shared-one-"));
  mkdirSync(path.join(dir, "src"));
  writeFileSync(path.join(dir, "package.json"), '{ "dependencies": { "react-router-dom": "7" } }');
  writeFileSync(
    path.join(dir, "src/App.tsx"),
    `import { Route, Routes } from "react-router-dom";
export default function App() {
  return (
    <Shell>
      <Routes>
        <Route path="/" element={<Customers />} />
        <Route path="/customers/:id" element={<Detail />} />
      </Routes>
    </Shell>
  );
}
function Shell({ children }) {
  return <div>{children}</div>;
}
function Customers() {
  return <main><Row /></main>;
}
function Detail() {
  return <main>one</main>;
}
function Row() {
  return <p>a</p>;
}
`,
  );
  const pages = (line: number) => partAt(dir, "src/App.tsx", line)?.pages;
  expect(pages(16)).toEqual(["/"]);
  expect(pages(22)).toEqual(["/"]);
  expect(pages(13)).toEqual(["/", "/customers/:id"]);
  expect(partsToAsk(changedParts(dir, at("src/App.tsx", 16)), { route: "/", element: true })).toEqual([]);
  rmSync(dir, { recursive: true, force: true });
});

it("counts a component by the name each file imports it under", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-shared-named-"));
  for (const d of ["app/blog", "app/tags", "components"]) mkdirSync(path.join(dir, d), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), '{ "dependencies": { "next": "15" } }');
  writeFileSync(
    path.join(dir, "components/Link.tsx"),
    `import Link from "next/link";\nconst CustomLink = (p) => {\n  return <Link {...p} />;\n};\nexport default CustomLink;\n`,
  );
  for (const page of ["blog", "tags"])
    writeFileSync(
      path.join(dir, `app/${page}/page.tsx`),
      `import Link from "@/components/Link";\nexport default function Page() {\n  return <main><Link href="/">a</Link></main>;\n}\n`,
    );
  expect(partAt(dir, "components/Link.tsx", 3)).toEqual({ name: "CustomLink", file: "components/Link.tsx", places: 2, pages: ["/blog", "/tags"] });
  rmSync(dir, { recursive: true, force: true });
});
