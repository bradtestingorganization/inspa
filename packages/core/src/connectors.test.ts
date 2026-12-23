import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverConnectors, extractConnectors, handlerLabel, matchRouteTarget } from "./connectors.js";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-connectors-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

describe("extractConnectors", () => {
  it("finds links: <Link to>, <a href>, a form action and nav objects, with their text", () => {
    const found = extractConnectors(
      [
        'import { Link } from "react-router-dom";',
        'export const nav = [{ href: "/dashboard", label: "Dashboard" }];',
        "export function Row({ id }: { id: string }) {",
        "  return (",
        "    <div>",
        "      <Link to={`/invoices/${id}`}>Globex row</Link>",
        '      <a href="https://example.com/x">Out</a>',
        '      <a href="/help?topic=a#b">Help &rarr;</a>',
        '      <form action="/search"><input /></form>',
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
      "src/Row.tsx",
    );
    expect(found).toEqual([
      { kind: "link", href: "/dashboard", text: "Dashboard", file: "src/Row.tsx", line: 2, col: 21 },
      { kind: "link", href: "/invoices/:param", text: "Globex row", file: "src/Row.tsx", line: 6, col: 7 },
      { kind: "link", href: "/help", text: "Help →", file: "src/Row.tsx", line: 8, col: 7 },
      { kind: "link", href: "/search", file: "src/Row.tsx", line: 9, col: 7 },
    ]);
  });

  it("finds redirects: navigate and router.push in handlers, redirect() and <Navigate>, named after the handler", () => {
    const found = extractConnectors(
      [
        "export function NewInvoice() {",
        "  const navigate = useNavigate();",
        '  const handleCreate = async () => { await save(); navigate("/invoices"); };',
        '  if (!user) return <Navigate to="/login" />;',
        '  return <button onClick={() => router.push("/invoices/new")}>Duplicate</button>;',
        "}",
        'export async function loader() { return redirect("/dashboard"); }',
        'history.replace("/x"); // top level: no text',
        'list.push("/not-a-redirect");',
      ].join("\n"),
      "src/NewInvoice.tsx",
    );
    expect(found.map((c) => [c.kind, c.href, c.text ?? null])).toEqual([
      ["redirect", "/invoices", "after Create"],
      ["redirect", "/login", null],
      ["redirect", "/invoices/new", "after Duplicate"],
      ["redirect", "/dashboard", "after Loader"],
      ["redirect", "/x", null],
    ]);
  });

  it("names a handler for the label", () => {
    expect(handlerLabel("handleCreateInvoice")).toBe("Create invoice");
    expect(handlerLabel("onSave")).toBe("Save");
    expect(handlerLabel("submit_form")).toBe("Submit form");
  });
});

describe("matchRouteTarget", () => {
  const routes = [{ path: "/" }, { path: "/invoices" }, { path: "/invoices/new" }, { path: "/invoices/:id" }, { path: "/docs/*" }];
  it("prefers an exact path, then the most static route", () => {
    expect(matchRouteTarget("/invoices/new", routes)).toBe("/invoices/new");
    expect(matchRouteTarget("/invoices/42", routes)).toBe("/invoices/:id");
    expect(matchRouteTarget("/invoices/:param", routes)).toBe("/invoices/:id");
    expect(matchRouteTarget("/docs/a/b", routes)).toBe("/docs/*");
    expect(matchRouteTarget("/", routes)).toBe("/");
    expect(matchRouteTarget("/nowhere", routes)).toBeNull();
    expect(matchRouteTarget("/invoices/1/edit", routes)).toBeNull();
  });
});

describe("discoverConnectors", () => {
  it("matches targets to the app's routes, and sets from for a file route's own screen", () => {
    const root = project({
      "src/routes/invoices/index.tsx": 'export default function Invoices() { return <a href="/invoices/7">Globex</a>; }\n',
      "src/routes/invoices/[id].tsx": "export default function Detail() { return <p>Detail</p>; }\n",
      "src/routes/index.tsx": "export default function Home() { return <p>Home</p>; }\n",
      "src/layout/Nav.tsx": 'export const nav = [{ href: "/invoices", label: "Invoices" }];\n',
      "src/layout/Nav.test.tsx": 'const x = <a href="/test-only">t</a>;\n',
    });
    const { connectors } = discoverConnectors(root);
    expect(connectors).toEqual([
      {
        id: "src/layout/Nav.tsx:link:/invoices#1",
        kind: "link",
        from: [],
        to: "/invoices",
        href: "/invoices",
        text: "Invoices",
        source: { file: "src/layout/Nav.tsx", line: 1 },
        found: "code",
      },
      {
        id: "src/routes/invoices/index.tsx:link:/invoices/7#1",
        kind: "link",
        from: ["/invoices"],
        to: "/invoices/:id",
        href: "/invoices/7",
        text: "Globex",
        source: { file: "src/routes/invoices/index.tsx", line: 1 },
        found: "code",
      },
    ]);
  });

  it("finds the demo app's nav links (ledgerly)", () => {
    const root = path.resolve(__dirname, "../../../examples/ledgerly");
    const { connectors } = discoverConnectors(root);
    const nav = connectors.filter((c) => c.source.file === "src/layout/Sidebar.tsx").map((c) => [c.to, c.text]);
    expect(nav).toEqual([
      ["/dashboard", "Dashboard"],
      ["/invoices", "Invoices"],
      ["/customers", "Customers"],
      ["/settings", "Settings"],
    ]);
  });

  it("keeps a connector's id when the code above it moves, and counts repeats of one target", () => {
    const root = project({ "src/Nav.tsx": 'const a = <a href="/x">One</a>;\nconst b = <a href="/x">Two</a>;\n' });
    const before = discoverConnectors(root).connectors.map((c) => c.id);
    expect(before).toEqual(["src/Nav.tsx:link:/x#1", "src/Nav.tsx:link:/x#2"]);
    writeFileSync(path.join(root, "src/Nav.tsx"), '// a new line\n\nconst a = <a href="/x">One</a>;\nconst b = <a href="/x">Two</a>;\n');
    const after = discoverConnectors(root).connectors;
    expect(after.map((c) => c.id)).toEqual(before);
    expect(after.map((c) => c.source.line)).toEqual([3, 4]);
  });

  it("is empty for an empty project", () => {
    expect(discoverConnectors(project({ "README.md": "# hi\n" }))).toEqual({ connectors: [] });
  });
});
