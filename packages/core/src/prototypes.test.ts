import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pascalCase, promotePrototypeSource, promotionTarget, prototypePromotions, screenDraftSlugs, validPromotionFile, validPromotionRoute } from "./prototypes.js";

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
    for (const bad of ["../x.tsx", "/abs.tsx", "src/x.ts", ".inspa/prototypes/x.tsx", "inspa/drafts/x/A.tsx", "src//x.tsx", "src/./x.tsx"]) expect(validPromotionFile(bad)).toBe(false);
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
