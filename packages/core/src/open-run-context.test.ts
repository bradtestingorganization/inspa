import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { describeOpenRun, fakeOpenPlan } from "@inspa/agents";
import { entryFiles, openRunContext } from "./open-run-context.js";

const LEDGERLY = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`../../../e2e/fixtures/${name}`, import.meta.url));

let tmp: string | undefined;
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

describe("openRunContext (#1133)", () => {
  it("gives the demo's screens their page files, and the app shell", () => {
    const { openRun, anchor } = openRunContext(LEDGERLY, { visible: ["/invoices"], focus: "/invoices" });
    expect(anchor).toBe("src/main.tsx:1");
    // Ledgerly's router is hand-rolled (links only): discovery has no page for it, so the name guess, marked as one.
    expect(openRun.screens.find((s) => s.route === "/invoices")).toMatchObject({ file: "src/billing/InvoicesPage.tsx", source: "guess" });
    expect(openRun.shell).toEqual(["src/App.tsx"]);
    expect(openRun.focus).toBe("/invoices");
    expect(openRun.entry).toBeUndefined();
  });

  it("walks a router-less app's entry and what it imports", () => {
    tmp = mkdtempSync(join(tmpdir(), "inspa-open-ctx-"));
    mkdirSync(join(tmp, "src"));
    writeFileSync(join(tmp, "src/main.tsx"), 'import { App } from "./App.js";\nimport "./index.css";\nimport { createRoot } from "react-dom/client";\n');
    writeFileSync(join(tmp, "src/App.tsx"), 'import { Counter } from "./Counter";\nexport const App = () => <Counter />;\n');
    writeFileSync(join(tmp, "src/Counter.tsx"), "export const Counter = () => <button>0</button>;\n");
    writeFileSync(join(tmp, "src/index.css"), "body{}\n");
    expect(entryFiles(tmp)).toEqual(["src/main.tsx", "src/App.tsx", "src/Counter.tsx"]);
    const { openRun, anchor } = openRunContext(tmp);
    expect(openRun).toEqual({ screens: [], entry: ["src/main.tsx", "src/App.tsx", "src/Counter.tsx"] });
    // main.tsx draws nothing, so no element there could be named.
    expect(anchor).toBe("src/App.tsx:1");
  });

  it("starts from a page that draws something when the home page only redirects", () => {
    expect(openRunContext(fixture("next16-app")).anchor).toMatch(/^app\/(clients|invoices)\/page\.jsx:1$/);
  });

  it("names the page discovery resolves even when its file name doesn't match the URL (#1387)", () => {
    tmp = mkdtempSync(join(tmpdir(), "inspa-open-ctx-"));
    mkdirSync(join(tmp, "src/screens"), { recursive: true });
    writeFileSync(join(tmp, "src/main.tsx"), 'import { App } from "./App";\n');
    writeFileSync(
      join(tmp, "src/App.tsx"),
      [
        'import { BrowserRouter, Route, Routes } from "react-router-dom";',
        'import { InvoicesPage } from "./screens/InvoicesPage";',
        'import { BillingPlans } from "./screens/BillingPlans";',
        "export const App = () => (",
        "  <BrowserRouter>",
        "    <Routes>",
        '      <Route path="/billing" element={<InvoicesPage />} />',
        '      <Route path="/plans" element={<BillingPlans />} />',
        "    </Routes>",
        "  </BrowserRouter>",
        ");",
        "",
      ].join("\n"),
    );
    writeFileSync(join(tmp, "src/screens/InvoicesPage.tsx"), "export function InvoicesPage() {\n  return <h1>Invoices</h1>;\n}\n");
    writeFileSync(join(tmp, "src/screens/BillingPlans.tsx"), "export function BillingPlans() {\n  return <h1>Plans</h1>;\n}\n");
    const { openRun } = openRunContext(tmp);
    // The name guess would say BillingPlans.tsx for /billing; discovery knows InvoicesPage draws it.
    expect(openRun.screens.find((s) => s.route === "/billing")).toEqual({
      route: "/billing",
      name: "Billing",
      file: "src/screens/InvoicesPage.tsx",
      source: "page",
    });
    // The routes render inside App.tsx, the file that declares them: that is the shell, on both screens.
    expect(openRun.shell).toEqual(["src/App.tsx"]);
    expect(fakeOpenPlan({ prompt: "make the billing title bigger", openRun })?.items[0]?.file).toBe("src/screens/InvoicesPage.tsx");
  });

  it("uses SR-1's pages and the layout as the shell on a react-router app (#1387)", () => {
    const { openRun } = openRunContext(fixture("react-router-app"));
    const byRoute = Object.fromEntries(openRun.screens.map((s) => [s.route, s]));
    expect(byRoute["/"]).toMatchObject({ file: "src/screens/HomePage.tsx", source: "page" });
    expect(byRoute["/projects"]).toMatchObject({ file: "src/screens/ProjectsPage.tsx", source: "page" });
    expect(byRoute["/projects/:id"]).toMatchObject({ file: "src/screens/ProjectPage.tsx", source: "page" });
    expect(openRun.shell).toEqual(["src/layout/Layout.tsx"]);
    expect(openRun.shells).toEqual([{ file: "src/layout/Layout.tsx", screens: ["/", "/projects", "/projects/:id", "/reports"] }]);
  });

  for (const [name, page, layout] of [
    ["next-app-routes", "app/invoices/page.tsx", "app/layout.tsx"],
    ["next-pages-routes", "pages/invoices.tsx", "pages/_app.tsx"],
    ["tanstack-router-routes", "src/routes/invoices.tsx", "src/routes/__root.tsx"],
  ] as const) {
    it(`on the ${name} fixture, plans Invoices' real page, and a footer on every screen in the layout once (#1387)`, () => {
      const { openRun } = openRunContext(fixture(name));
      expect(openRun.screens.find((s) => s.route === "/invoices")).toMatchObject({ file: page, source: "page" });
      expect(openRun.shell).toEqual([layout]);
      expect(fakeOpenPlan({ prompt: "make the invoices table header bold", openRun })).toEqual({
        items: [{ file: page, screen: "/invoices", why: "the Invoices screen" }],
      });
      expect(fakeOpenPlan({ prompt: "add a footer to every screen", openRun })).toEqual({
        items: [{ file: layout, screen: "*", why: "shared by every screen" }],
      });
      expect(describeOpenRun(openRun)).toContain(`Shared by every screen (the app shell): ${layout}.`);
    });
  }

  it("tells the agent which screens share a layout that isn't on every screen (#1387)", () => {
    tmp = mkdtempSync(join(tmpdir(), "inspa-open-ctx-"));
    writeFileSync(join(tmp, "package.json"), JSON.stringify({ dependencies: { next: "15.0.0" } }));
    writeFileSync(join(tmp, "next.config.mjs"), "export default {};\n");
    mkdirSync(join(tmp, "app/settings/team"), { recursive: true });
    writeFileSync(join(tmp, "app/layout.tsx"), "export default function Root({ children }) {\n  return <html><body>{children}</body></html>;\n}\n");
    writeFileSync(join(tmp, "app/page.tsx"), "export default function Home() {\n  return <h1>Home</h1>;\n}\n");
    writeFileSync(join(tmp, "app/settings/layout.tsx"), "export default function S({ children }) {\n  return <section>{children}</section>;\n}\n");
    writeFileSync(join(tmp, "app/settings/page.tsx"), "export default function Settings() {\n  return <h1>Settings</h1>;\n}\n");
    writeFileSync(join(tmp, "app/settings/team/page.tsx"), "export default function Team() {\n  return <h1>Team</h1>;\n}\n");
    const { openRun } = openRunContext(tmp);
    expect(openRun.shell).toEqual(["app/layout.tsx"]);
    expect(openRun.shells).toEqual([
      { file: "app/layout.tsx", screens: ["/", "/settings", "/settings/team"] },
      { file: "app/settings/layout.tsx", screens: ["/settings", "/settings/team"] },
    ]);
    expect(describeOpenRun(openRun)).toContain("Shared by 2 screens (/settings, /settings/team): app/settings/layout.tsx.");
  });
});
