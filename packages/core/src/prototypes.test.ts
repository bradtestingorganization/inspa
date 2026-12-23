import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseIntent, writeIntent } from "./draft-intent.js";
import { discoverRoutes } from "./routes.js";
import {
  DraftPageError,
  draftPageSource,
  handoffIntentSection,
  makeDraftPage,
  proposedRoute,
  pascalCase,
  promotePrototypeSource,
  promotePrototypesInTree,
  promotionTarget,
  fileRoutedPage,
  withFileRoute,
  PrototypePromotionError,
  withOriginPage,
  prototypePromotions,
  recordDraftsHandedOff,
  screenDraftSlugs,
  validPromotionFile,
  validPromotionRoute,
  stateBranchOf,
  withStateBranch,
} from "./prototypes.js";

let root: string;
const touch = (f: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), "");
};
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-promote-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("promotionTarget (#437)", () => {
  it("follows the repo's page folder and naming", () => {
    touch("src/main.tsx");
    expect(promotionTarget(root, "billing-overview")).toEqual({ slug: "billing-overview", file: "src/pages/BillingOverview.tsx", route: "/billing-overview" });
    touch("src/routes/settings.tsx");
    touch("src/routes/index.tsx");
    expect(promotionTarget(root, "billing-overview").file).toBe("src/routes/billing-overview.tsx");
    touch("src/pages/Home.tsx");
    expect(promotionTarget(root, "billing-overview").file).toBe("src/pages/BillingOverview.tsx");
    touch("app/page.tsx");
    expect(promotionTarget(root, "billing-overview").file).toBe("app/billing-overview/page.tsx");
  });

  it("with no src/: pages/", () => {
    expect(promotionTarget(root, "a-b").file).toBe("pages/AB.tsx");
    expect(pascalCase("a-b-2")).toBe("AB2");
  });
});

describe("promotionTarget on file-system routers (SR-10)", () => {
  it("Next Pages: pages/<slug>.tsx, lower case, so Next serves /<slug>", () => {
    touch("next.config.mjs");
    touch("pages/_app.tsx");
    touch("pages/index.tsx");
    touch("pages/Reports.tsx");
    expect(promotionTarget(root, "pricing")).toEqual({ slug: "pricing", file: "pages/pricing.tsx", route: "/pricing" });
  });

  it("Next Pages under src/: src/pages/<slug>.tsx; Next App wins when app/ has a page", () => {
    touch("next.config.js");
    touch("src/pages/_app.tsx");
    expect(promotionTarget(root, "pricing").file).toBe("src/pages/pricing.tsx");
    touch("app/page.tsx");
    expect(promotionTarget(root, "pricing").file).toBe("app/pricing/page.tsx");
  });

  it("TanStack file routes: src/routes/<slug>.tsx, even with PascalCase routes beside __root", () => {
    touch("src/routes/__root.tsx");
    touch("src/routes/Invoices.tsx");
    touch("src/routes/Reports.tsx");
    expect(promotionTarget(root, "pricing").file).toBe("src/routes/pricing.tsx");
  });
});

describe("withFileRoute (SR-10)", () => {
  it("routes a default-exported function, keeping only the Route export", () => {
    const out = withFileRoute(`import { Card } from "../components/Card";\n\nexport default function Pricing() {\n  return <Card />;\n}\n`, "/pricing");
    expect(out).toBe(
      `import { createFileRoute } from "@tanstack/react-router";\nimport { Card } from "../components/Card";\n\nfunction Pricing() {\n  return <Card />;\n}\n\nexport const Route = createFileRoute("/pricing")({ component: Pricing });\n`,
    );
  });

  it("names an anonymous default, reuses a tanstack import, and handles `export { X as default }`", () => {
    expect(withFileRoute(`export default function () {\n  return null;\n}\n`, "/a")).toContain(`function RoutePage() {`);
    const out = withFileRoute(
      `import { Link } from "@tanstack/react-router";\nfunction P() { return <Link to="/" />; }\nexport { P as default }; // inspa: seed\n`,
      "/b",
    );
    expect(out).toContain(`import { createFileRoute, Link } from "@tanstack/react-router";`);
    expect(out).not.toContain("as default");
    expect(out).toContain(`export const Route = createFileRoute("/b")({ component: P });`);
  });

  it("leaves a route file alone and refuses a module with no default export", () => {
    const routed = `export const Route = createFileRoute("/invoices")({ component: X });\n`;
    expect(withFileRoute(routed, "/invoices")).toBe(routed);
    expect(() => withFileRoute(`export function X() {}\n`, "/x")).toThrow(PrototypePromotionError);
    expect(() => withFileRoute(`export function X() {}\n`, "/x")).toThrow(/no default export/);
  });
});

describe("fileRoutedPage / routeTreeWithFile (SR-10)", () => {
  const TREE = [
    `import { Route as rootRouteImport } from "./routes/__root.js";`,
    `import { Route as IndexRouteImport } from "./routes/index.js";`,
    `import { Route as InvoicesRouteImport } from "./routes/invoices.js";`,
    ``,
    `const IndexRoute = IndexRouteImport.update({ id: "/", path: "/", getParentRoute: () => rootRouteImport } as never);`,
    `const InvoicesRoute = InvoicesRouteImport.update({ id: "/invoices", path: "/invoices", getParentRoute: () => rootRouteImport } as never);`,
    ``,
    `export const routeTree = rootRouteImport._addFileChildren({ IndexRoute, InvoicesRoute });`,
    ``,
  ].join("\n");
  const tanstackApp = () => {
    touch("src/routes/__root.tsx");
    touch("src/routes/index.tsx");
    touch("src/routes/invoices.tsx");
    writeFileSync(path.join(root, "src/routeTree.gen.ts"), TREE);
  };

  it("adds the new route to a hand-kept tree in its own shape", () => {
    tanstackApp();
    const r = fileRoutedPage(root, "src/routes/pricing.tsx", "/pricing", `export default function Pricing() { return null; }\n`);
    expect(r.code).toContain(`export const Route = createFileRoute("/pricing")({ component: Pricing });`);
    expect(r.also).toEqual([
      {
        file: "src/routeTree.gen.ts",
        data: TREE.replace(`from "./routes/invoices.js";`, `from "./routes/invoices.js";\nimport { Route as PricingRouteImport } from "./routes/pricing.js";`)
          .replace(
            `"/invoices", getParentRoute: () => rootRouteImport } as never);`,
            `"/invoices", getParentRoute: () => rootRouteImport } as never);\nconst PricingRoute = PricingRouteImport.update({ id: "/pricing", path: "/pricing", getParentRoute: () => rootRouteImport } as never);`,
          )
          .replace("{ IndexRoute, InvoicesRoute }", "{ IndexRoute, InvoicesRoute, PricingRoute }"),
      },
    ]);
  });

  it("leaves the tree to the router plugin, and to itself when the file is in it already", () => {
    tanstackApp();
    expect(fileRoutedPage(root, "src/routes/invoices.tsx", "/invoices", `export default function I() { return null; }\n`).also).toEqual([]);
    writeFileSync(path.join(root, "vite.config.ts"), `import { tanstackRouter } from "@tanstack/router-plugin/vite";\n`);
    expect(fileRoutedPage(root, "src/routes/pricing.tsx", "/pricing", `export default function P() { return null; }\n`).also).toEqual([]);
  });

  it("refuses in plain words when the tree is missing or in a shape it can't add to", () => {
    touch("src/routes/__root.tsx");
    expect(() => fileRoutedPage(root, "src/routes/pricing.tsx", "/pricing", `export default function P() { return null; }\n`)).toThrow(
      /route tree \(src\/routeTree\.gen\.ts\) isn't there/,
    );
    writeFileSync(path.join(root, "src/routeTree.gen.ts"), `export const routeTree = makeTree();\n`);
    expect(() => fileRoutedPage(root, "src/routes/pricing.tsx", "/pricing", `export default function P() { return null; }\n`)).toThrow(
      /isn't in a shape inspa can add to/,
    );
  });

  it("other routers get the code as it is", () => {
    touch("next.config.mjs");
    touch("pages/_app.tsx");
    const code = `export default function P() { return null; }\n`;
    expect(fileRoutedPage(root, "pages/pricing.tsx", "/pricing", code)).toEqual({ code, also: [] });
  });
});

describe("promotePrototypeSource (#437)", () => {
  it("re-points relative imports and rewrites prototype links to promoted routes only", () => {
    const code = [
      `// Prototype screen made with Inspa. It is served at /__inspa/proto/<slug> in dev only.`,
      `// Build the page from the app's own components, layout and design tokens.`,
      `import { Button } from "../../../src/components/Button.js";`,
      `import "../../../src/App.css";`,
      `import React from "react";`,
      `const Lazy = React.lazy(() => import("../../../src/Big.js"));`,
      `export default () => <><a href="/__inspa/proto/a">A</a><a href="/__inspa/proto/b-2">B</a><a href="/__inspa/proto/abc">C</a></>;`,
    ].join("\n");
    const out = promotePrototypeSource(code, "inspa/drafts/x/A.tsx", "src/pages/X.tsx", new Map([["a", "/alpha"]]));
    expect(out.code).toContain(`from "../components/Button.js"`);
    expect(out.code).toContain(`import "../App.css"`);
    expect(out.code).toContain(`from "react"`);
    expect(out.code).toContain(`import("../Big.js")`);
    expect(out.code).toContain(`href="/alpha"`);
    expect(out.code).toContain(`href="/__inspa/proto/abc"`);
    expect(out.code.startsWith("// Page made with Inspa")).toBe(true);
    expect(out.unresolvedLinks).toEqual(["abc", "b-2"]);
  });

  it("validates targets", () => {
    expect(validPromotionFile("src/pages/X.tsx")).toBe(true);
    for (const bad of ["../x.tsx", "/abs.tsx", "src/x.ts", ".inspa/prototypes/x.tsx", "inspa/drafts/x/A.tsx", "src//x.tsx", "src/./x.tsx"])
      expect(validPromotionFile(bad)).toBe(false);
    expect(validPromotionRoute("/billing/:id")).toBe(true);
    for (const bad of ["billing", "/__inspa/proto/x", "//evil", "/a b"]) expect(validPromotionRoute(bad)).toBe(false);
  });
});

describe("screen drafts in the working tree (#28)", () => {
  it("lists draft folders with an A.tsx and no proposal sidecar, as their promotions", () => {
    expect(screenDraftSlugs(root)).toEqual([]);
    touch("src/main.tsx");
    touch("inspa/drafts/billing/A.tsx");
    touch("inspa/drafts/billing/intent.md");
    touch("inspa/drafts/welcome/A.tsx");
    touch("inspa/drafts/welcome/B.tsx");
    // A component proposal's folder, a folder with no first take, a bad name, a stray file: not screens.
    touch("inspa/drafts/status-cell/StatusCell.tsx");
    touch("inspa/drafts/status-cell/StatusCell.json");
    touch("inspa/drafts/notes/intent.md");
    touch("inspa/drafts/Bad_Name/A.tsx");
    touch("inspa/drafts/loose.tsx");
    expect(screenDraftSlugs(root)).toEqual(["billing", "welcome"]);
    expect(prototypePromotions(root)).toEqual([
      { slug: "billing", file: "inspa/drafts/billing/A.tsx", target: { slug: "billing", file: "src/pages/Billing.tsx", route: "/billing" } },
      { slug: "welcome", file: "inspa/drafts/welcome/A.tsx", target: { slug: "welcome", file: "src/pages/Welcome.tsx", route: "/welcome" } },
    ]);
  });
});

describe("promotePrototypesInTree marks each promoted screen's intent.md (#564)", () => {
  const run = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

  it("a promoted screen's record moves to proposal; one not promoted keeps its status", async () => {
    run("init", "-q", "-b", "main");
    run("config", "user.email", "t@example.com");
    run("config", "user.name", "T");
    touch("src/main.tsx");
    run("add", "-A");
    run("commit", "-q", "-m", "base");
    const base = run("rev-parse", "HEAD^{tree}");
    for (const slug of ["pricing", "other"]) {
      mkdirSync(path.join(root, "inspa/drafts", slug), { recursive: true });
      writeFileSync(path.join(root, "inspa/drafts", slug, "A.tsx"), "export default function P() { return <main />; }\n");
      writeIntent(root, slug, { draft: slug, status: "draft", asked: "A page", references: [], takes: [{ letter: "A", summary: "A page" }], offSystem: [] });
    }
    run("add", "-A");
    run("commit", "-q", "-m", "drafts");
    const tree = run("rev-parse", "HEAD^{tree}");
    const r = await promotePrototypesInTree(root, tree, base, [{ slug: "pricing", file: "src/pages/Pricing.tsx", route: "/pricing" }]);
    expect(r.promoted.map((p) => p.slug)).toEqual(["pricing"]);
    const status = (slug: string) => parseIntent(readFileSync(path.join(root, "inspa/drafts", slug, "intent.md"), "utf8")).status;
    expect(status("pricing")).toBe("proposal");
    expect(status("other")).toBe("draft");
  });
});

describe("the hand-off carries each promoted draft's intent record (#564)", () => {
  const picked = () =>
    writeIntent(root, "welcome", {
      draft: "welcome",
      status: "proposal", // promote moved it on from "picked B"; the take notes still say which
      by: "Maya, with Claude Code",
      asked: "First screen after sign-up. Calm, one action.",
      references: ["onboarding-ref.png", "https://linear.app/welcome"],
      criteria: ["scannability"],
      takes: [
        { letter: "A", summary: "stat-first, two cards", note: "rejected: too busy" },
        { letter: "B", summary: "big preview, one button", note: "picked, 3 votes to 1" },
        { letter: "C", summary: "split layout", note: "rejected" },
      ],
      offSystem: [{ token: "--radius-xl", value: "20px", note: "not in tokens.css" }],
    });
  const status = (slug: string) => parseIntent(readFileSync(path.join(root, "inspa/drafts", slug, "intent.md"), "utf8")).status;

  it("lists what was asked, by whom, the pick and why, the other takes, references and proposed tokens", () => {
    picked();
    const md = handoffIntentSection(root, ["welcome"]).join("\n");
    expect(md).toContain("## Why these pages look this way");
    expect(md).toContain("### `welcome`");
    expect(md).toContain("- **Asked:** “First screen after sign-up. Calm, one action.”");
    expect(md).toContain("- **By:** Maya, with Claude Code");
    expect(md).toContain("- **Picked:** B, big preview, one button (picked, 3 votes to 1)");
    expect(md).toContain("- **Other takes:** A, stat-first, two cards (rejected: too busy); C, split layout (rejected)");
    expect(md).toContain("- **Judged on:** scannability");
    expect(md).toContain("- **References:** onboarding-ref.png, https://linear.app/welcome");
    expect(md).toContain("- **Proposed tokens:** --radius-xl: 20px (not in tokens.css)");
  });

  it("reads the pick from the status too, and lists plain takes when nothing was picked", () => {
    writeIntent(root, "pricing", { draft: "pricing", status: "picked A", references: [], takes: [{ letter: "A", summary: "one plan" }], offSystem: [] });
    writeIntent(root, "plain", {
      draft: "plain",
      status: "draft",
      asked: "A page",
      references: [],
      takes: [{ letter: "A", summary: "A page" }],
      offSystem: [],
    });
    const md = handoffIntentSection(root, ["pricing", "plain"]).join("\n");
    expect(md).toContain("- **Picked:** A, one plan");
    expect(md).toMatch(/### `plain`\n\n- \*\*Asked:\*\* “A page”\n- \*\*Takes:\*\* A, A page\n/);
  });

  it("is empty when no draft has a record, and skips bad names and unreadable records", () => {
    expect(handoffIntentSection(root, [])).toEqual([]);
    expect(handoffIntentSection(root, ["nothing-here", "../etc", "Bad Name"])).toEqual([]);
    mkdirSync(path.join(root, "inspa/drafts/broken/intent.md"), { recursive: true }); // a folder where the file should be
    expect(handoffIntentSection(root, ["broken"])).toEqual([]);
  });

  it("makes designer text safe for the PR body and clips a long ask", () => {
    writeIntent(root, "risky", {
      draft: "risky",
      status: "draft",
      asked: `Ping @octocat <!-- hide --> \`code\` ${"long ".repeat(200)}`,
      references: [],
      takes: [],
      offSystem: [],
    });
    const md = handoffIntentSection(root, ["risky"]).join("\n");
    expect(md).not.toMatch(/@octocat/);
    expect(md).toContain("@‍octocat");
    expect(md).toContain("&lt;!-- hide -->");
    expect(md).toContain("\\`code\\`");
    const asked = md.split("\n").find((l) => l.startsWith("- **Asked:**"))!;
    expect(asked.length).toBeLessThan(560);
    expect(asked).toContain("…”");
  });

  it("marks each carried draft handed-off, keeps its folder, and never throws on one it can't write", () => {
    picked();
    mkdirSync(path.join(root, "inspa/drafts/broken/intent.md"), { recursive: true });
    expect(recordDraftsHandedOff(root, ["welcome", "broken", "welcome"])).toEqual(["welcome"]);
    expect(status("welcome")).toBe("handed-off");
    expect(readFileSync(path.join(root, "inspa/drafts/welcome/intent.md"), "utf8")).toContain("B  big preview, one button");
    // The section still reads it, with the pick from the take notes.
    expect(handoffIntentSection(root, ["welcome"]).join("\n")).toContain("- **Picked:** B, big preview, one button");
  });
});

// SR-6 (#1142): Make it real on a new screen writes its page and wires its route, both or neither.
const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../e2e/fixtures/react-router-app");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

describe("proposedRoute", () => {
  it("is the screen's name as a route", () => {
    expect(proposedRoute("Pricing")).toBe("/pricing");
    expect(proposedRoute("New screen")).toBe("/new-screen");
    expect(proposedRoute("  Café & Bar! ")).toBe("/cafe-bar");
    expect(proposedRoute("!!")).toBe("");
  });
});

describe("makeDraftPage on a react-router app", () => {
  beforeEach(() => cpSync(fixture, root, { recursive: true }));

  it("writes the page at the promotion target and adds its route, which discovery reads back", () => {
    const before = read("src/App.tsx");
    const made = makeDraftPage(root, { name: "Pricing" });
    expect(made).toMatchObject({ route: "/pricing", file: "src/pages/Pricing.tsx", component: "Pricing", routerFile: "src/App.tsx" });
    expect(made.files).toEqual(["src/pages/Pricing.tsx", "src/App.tsx"]);
    expect(read("src/pages/Pricing.tsx")).toBe(draftPageSource("Pricing", "Pricing"));
    expect(read("src/App.tsx")).not.toBe(before);
    const route = discoverRoutes(root).routes.find((r) => r.path === "/pricing");
    expect(route?.page?.file).toBe("src/pages/Pricing.tsx");
  });

  it("takes an edited route and a screen draft's code", () => {
    mkdirSync(path.join(root, "inspa/drafts/pricing"), { recursive: true });
    writeFileSync(
      path.join(root, "inspa/drafts/pricing/A.tsx"),
      'import { Sidebar } from "../../../src/layout/Sidebar.js";\nexport default function Draft() {\n  return <Sidebar />;\n}\n',
    );
    const made = makeDraftPage(root, { name: "Pricing", route: "/plans", draft: "pricing" });
    expect(made).toMatchObject({ route: "/plans", file: "src/pages/Plans.tsx", component: "Plans" });
    expect(read("src/pages/Plans.tsx")).toContain('from "../layout/Sidebar.js"');
  });

  it("puts nothing on disk when the route is refused", () => {
    const before = read("src/App.tsx");
    expect(() => makeDraftPage(root, { name: "Projects again", route: "/projects" })).toThrow(DraftPageError);
    expect(existsSync(path.join(root, "src/pages"))).toBe(false);
    expect(read("src/App.tsx")).toBe(before);
  });

  it("refuses a page file that is already there, and a nameless screen", () => {
    mkdirSync(path.join(root, "src/pages"), { recursive: true });
    writeFileSync(path.join(root, "src/pages/Pricing.tsx"), "export default function Pricing() { return null; }\n");
    expect(() => makeDraftPage(root, { name: "Pricing" })).toThrow(expect.objectContaining({ reason: "taken" }));
    expect(() => makeDraftPage(root, { name: "?!" })).toThrow(expect.objectContaining({ reason: "invalid" }));
    expect(() => makeDraftPage(root, { name: "Invoice", route: "/invoices/:id" })).toThrow(expect.objectContaining({ reason: "invalid" }));
  });
});

describe("Make it real on the nightly's real-world app shapes (#1736)", () => {
  const put = (f: string, data: string) => {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), data);
  };
  const text = (f: string) => readFileSync(path.join(root, f), "utf8");
  // The nightly's recorded one-heading draft.
  const heading = () => put("inspa/drafts/pricing/A.tsx", "export default function Draft() {\n  return <h1>Pricing plans</h1>;\n}\n");
  const rootLayout = "export default function App() {\n  return <Outlet />;\n}\n";

  it("React Router 7 with flatRoutes (forge42 base-stack): the page in app/routes/ is the route, no router or test file is touched", () => {
    put("app/root.tsx", rootLayout);
    put("app/routes.ts", 'import { flatRoutes } from "@react-router/fs-routes"\n\nexport default flatRoutes({ ignoredRouteFiles: ["**/*.test.{ts,tsx}"] })\n');
    put("app/routes/_index.tsx", "export default function Index() {\n  return <p>Home</p>;\n}\n");
    const setup = 'import { Route, Routes } from "react-router";\nexport const stub = <Routes><Route path="/" element={<p />} /></Routes>;\n';
    put("tests/setup.browser.tsx", setup);
    heading();
    const routesTs = text("app/routes.ts");
    const made = makeDraftPage(root, { name: "Pricing", draft: "pricing" });
    expect(made).toMatchObject({ route: "/pricing", file: "app/routes/pricing.tsx", router: "file-routes" });
    expect(made.routerFile).toBeUndefined();
    expect(made.files).toEqual(["app/routes/pricing.tsx"]);
    expect(text("app/routes/pricing.tsx")).toContain("<h1>Pricing plans</h1>");
    expect(text("app/routes.ts")).toBe(routesTs);
    expect(text("tests/setup.browser.tsx")).toBe(setup);
    expect(existsSync(path.join(root, "pages"))).toBe(false);
  });

  it("React Router 7 with autoRoutes (epic-stack): the page in app/routes/, nothing else written", () => {
    put("app/root.tsx", rootLayout);
    put(
      "app/routes.ts",
      "import { type RouteConfig } from '@react-router/dev/routes'\nimport { autoRoutes } from 'react-router-auto-routes'\n\nexport default autoRoutes({ ignoredRouteFiles: ['.*'] }) satisfies RouteConfig\n",
    );
    put("app/routes/_marketing/index.tsx", "export default function Index() {\n  return <p>Home</p>;\n}\n");
    heading();
    const made = makeDraftPage(root, { name: "Pricing", draft: "pricing" });
    expect(made).toMatchObject({ file: "app/routes/_marketing/pricing.tsx", router: "file-routes", files: ["app/routes/_marketing/pricing.tsx"] });
  });

  it("React Router 7 with route() config: the page in app/routes/ and one route() entry in app/routes.ts", () => {
    put("app/root.tsx", rootLayout);
    put(
      "app/routes.ts",
      'import { index, route, type RouteConfig } from "@react-router/dev/routes";\n\nexport default [\n  index("routes/home.tsx"),\n  route("about", "routes/about.tsx"),\n] satisfies RouteConfig;\n',
    );
    put("app/routes/home.tsx", "export default function Home() {\n  return <p>Home</p>;\n}\n");
    put("app/routes/about.tsx", "export default function About() {\n  return <p>About</p>;\n}\n");
    const before = text("app/routes.ts");
    const made = makeDraftPage(root, { name: "Pricing" });
    expect(made).toMatchObject({ file: "app/routes/pricing.tsx", routerFile: "app/routes.ts", files: ["app/routes/pricing.tsx", "app/routes.ts"] });
    const after = text("app/routes.ts");
    expect(after).toContain('route("pricing", "routes/pricing.tsx")');
    expect(after.replace(/\n\s*route\("pricing", "routes\/pricing\.tsx"\),/, "")).toBe(before);
  });

  it("TanStack file routes with the router plugin (tanstack start, shadcn-admin): the page serves through createFileRoute, the tree is left to the plugin", () => {
    put("vite.config.ts", 'import { tanstackRouter } from "@tanstack/router-plugin/vite";\nexport default { plugins: [tanstackRouter()] };\n');
    put("src/routes/__root.tsx", 'import { createRootRoute } from "@tanstack/react-router";\nexport const Route = createRootRoute({});\n');
    put(
      "src/routes/index.tsx",
      'import { createFileRoute } from "@tanstack/react-router";\nexport const Route = createFileRoute("/")({ component: () => <p /> });\n',
    );
    put("src/routeTree.gen.ts", "// generated\n");
    heading();
    const made = makeDraftPage(root, { name: "Pricing", draft: "pricing" });
    expect(made).toMatchObject({ file: "src/routes/pricing.tsx", files: ["src/routes/pricing.tsx"] });
    const page = text("src/routes/pricing.tsx");
    expect(page).toContain('export const Route = createFileRoute("/pricing")({ component: Draft });');
    expect(page).toContain('import { createFileRoute } from "@tanstack/react-router";');
    expect(page).toContain("<h1>Pricing plans</h1>");
    expect(page).not.toMatch(/export default/);
    expect(text("src/routeTree.gen.ts")).toBe("// generated\n");
  });

  it("an app with no router (excalidraw) refuses before writing anything", () => {
    put("package.json", '{"dependencies":{"react":"19.0.0"}}');
    put("src/App.tsx", "export default function App() {\n  return <canvas />;\n}\n");
    heading();
    expect(() => makeDraftPage(root, { name: "Pricing", draft: "pricing" })).toThrow(
      expect.objectContaining({ reason: "no-router", message: "This app's routes aren't in a file inspa can edit, so the page wasn't made" }),
    );
    expect(existsSync(path.join(root, "src/pages"))).toBe(false);
    expect(existsSync(path.join(root, "pages"))).toBe(false);
  });
});

describe("makeDraftPage with existing: Make it a page on a placeholder route (#1462)", () => {
  beforeEach(() => {
    cpSync(fixture, root, { recursive: true });
    const app = read("src/App.tsx").replace(
      '          <Route path="projects" element={<ProjectsPage />} />\n',
      '          <Route path="projects" element={<ProjectsPage />} />\n          <Route path="settings" element={<p>Settings are on their way</p>} />\n',
    );
    writeFileSync(path.join(root, "src/App.tsx"), app);
  });

  it("writes the page and points the declared route at it, which discovery reads back", () => {
    expect(discoverRoutes(root).routes.find((r) => r.path === "/settings")?.page).toBeUndefined();
    const made = makeDraftPage(root, { name: "Settings", route: "/settings", existing: true });
    expect(made).toMatchObject({ route: "/settings", file: "src/pages/Settings.tsx", component: "Settings", routerFile: "src/App.tsx" });
    expect(made.files).toEqual(["src/pages/Settings.tsx", "src/App.tsx"]);
    const app = read("src/App.tsx");
    expect(app).toContain('<Route path="settings" element={<Settings />} />');
    expect(app.match(/path="settings"/g)).toHaveLength(1);
    expect(discoverRoutes(root).routes.find((r) => r.path === "/settings")?.page?.file).toBe("src/pages/Settings.tsx");
  });

  it("refuses a route with a page of its own, an undeclared route and a missing route, and leaves no page behind", () => {
    const before = read("src/App.tsx");
    expect(() => makeDraftPage(root, { name: "Projects", route: "/projects", existing: true })).toThrow(expect.objectContaining({ reason: "has-page" }));
    expect(() => makeDraftPage(root, { name: "Billing", route: "/billing", existing: true })).toThrow(expect.objectContaining({ reason: "not-found" }));
    expect(() => makeDraftPage(root, { name: "Settings", existing: true })).toThrow(expect.objectContaining({ reason: "invalid" }));
    expect(existsSync(path.join(root, "src/pages"))).toBe(false);
    expect(read("src/App.tsx")).toBe(before);
  });
});

describe("makeDraftPage on an app with no router config", () => {
  it("refuses with no-router and leaves no page behind", () => {
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "x", dependencies: { react: "19.0.0" } }));
    writeFileSync(path.join(root, "src/App.tsx"), 'export function App() {\n  return <a href="/invoices">Invoices</a>;\n}\n');
    expect(() => makeDraftPage(root, { name: "Pricing" })).toThrow(expect.objectContaining({ reason: "no-router" }));
    expect(existsSync(path.join(root, "src/pages"))).toBe(false);
  });
});

describe("withOriginPage (SR-8)", () => {
  const fixture = path.resolve(__dirname, "../../../e2e/fixtures/react-router-app");

  it("names the page that draws the screen an explore draft is made beside (SR-1's route → page)", () => {
    expect(withOriginPage(fixture, { route: "/projects" })).toEqual({ route: "/projects", file: "src/screens/ProjectsPage.tsx" });
    expect(withOriginPage(fixture, { route: "/projects/orchard" })?.file).toBe("src/screens/ProjectPage.tsx");
  });

  it("keeps a file the client named, and names none for a screen with no page of its own", () => {
    expect(withOriginPage(fixture, { route: "/projects", file: "src/x.tsx" })).toEqual({ route: "/projects", file: "src/x.tsx" });
    expect(withOriginPage(fixture, { route: "/nowhere" })).toEqual({ route: "/nowhere" });
    expect(withOriginPage(fixture, null)).toBeNull();
  });
});

describe("a page's state branch (DX-11, #1539)", () => {
  const PAGE = [
    "export function Page({ state }: { state: string }) {",
    "  return (",
    "    <main>",
    '      {state === "error" ? (',
    '        <p title="x: y">We couldn\'t load it</p>',
    '      ) : state === "empty" ? (',
    "        <p>No invoices yet</p>",
    "      ) : (",
    "        <table />",
    "      )}",
    '      {state === "loading" && <Spinner label={"a)b"} />}',
    "    </main>",
    "  );",
    "}",
  ].join("\n");

  it("finds a ternary arm, an && arm, and skips quotes, colons and brackets in strings", () => {
    const at = (state: string) => {
      const b = stateBranchOf(PAGE, state);
      return b && PAGE.slice(b.start, b.end).trim();
    };
    expect(at("empty")).toBe("(\n        <p>No invoices yet</p>\n      )");
    expect(at("error")).toBe('(\n        <p title="x: y">We couldn\'t load it</p>\n      )');
    expect(at("loading")).toBe('<Spinner label={"a)b"} />');
    expect(at("request-error")).toBeUndefined();
  });

  it("takes only the state's branch from a take", () => {
    const take = PAGE.replace("<main>", '<main className="loud">').replace("<p>No invoices yet</p>", "<p data-x>Nothing here</p>");
    const merged = withStateBranch(PAGE, take, "empty")!;
    expect(merged).toBe(PAGE.replace("<p>No invoices yet</p>", "<p data-x>Nothing here</p>"));
    expect(withStateBranch(PAGE, take, "request-error")).toBeUndefined();
  });
});

describe("a page's state branch on Ledgerly's Invoices page (DX-11, #1539)", () => {
  const PAGE = readFileSync(new URL("../../../examples/ledgerly/src/billing/InvoicesPage.tsx", import.meta.url), "utf8");
  it("finds the card body for empty and error, not the subtitle or the query parse", () => {
    for (const [state, words] of [
      ["empty", "No invoices yet"],
      ["error", "We couldn't load your invoices"],
    ] as const) {
      const b = stateBranchOf(PAGE, state)!;
      expect(PAGE.slice(b.start, b.end), state).toContain(words);
      expect(PAGE.slice(b.start, b.end).trim().startsWith("(")).toBe(true);
      expect(b.subject).toBe("state");
    }
    expect(stateBranchOf(PAGE, "loading")).toBeUndefined();
  });
});
