// Make it real on every router (SR-10, #1451; master doc › PM-Specs-SR): on SR-9's fixtures (Next App, Next Pages,
// TanStack file routes) with INSPA_AGENT=fake:
//   1. An explore draft named Pricing, Make it a new screen: its page lands where the router serves /pricing
//      (app/pricing/page.tsx, pages/pricing.tsx, src/routes/pricing.tsx with createFileRoute and its route-tree entry),
//      and a Pricing frame loads /pricing live.
//   2. A prompt on the Pricing screen targets the new page file.
//   3. Replace Invoices from an explore pick beside Invoices changes only the invoices page; one Undo restores it
//      byte-for-byte.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, openDesign, product, removeDir, seedWorkspace, startInspa } from "./helpers";

interface Fixture {
  name: string;
  /** The Invoices page file. */
  invoices: string;
  /** Where Make it a new screen puts Pricing, and what else it changes for the router to serve it. */
  pricing: string;
  also: string[];
}

const FIXTURES: Fixture[] = [
  { name: "next-app-routes", invoices: "app/invoices/page.tsx", pricing: "app/pricing/page.tsx", also: [] },
  { name: "next-pages-routes", invoices: "pages/invoices.tsx", pricing: "pages/pricing.tsx", also: [] },
  { name: "tanstack-router-routes", invoices: "src/routes/invoices.tsx", pricing: "src/routes/pricing.tsx", also: ["src/routeTree.gen.ts"] },
];

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/pricing", label: "Pricing", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  flows: [],
};

const PRICING_TAKE = `export default function Pricing() {\n  return (\n    <section>\n      <h1>Pricing</h1>\n      <p>Plans for every team.</p>\n    </section>\n  );\n}\n`;

// One fixture at a time: two `next dev` servers side by side cross-wire (#1381).
test.describe.configure({ mode: "default" });

for (const fx of FIXTURES) {
  test.describe(fx.name, () => {
    let app = "";
    let inspa: ChildProcess | undefined;
    let baseUrl = "";
    const headers = () => ({ origin: new URL(baseUrl).origin });
    const url = (p: string) => new URL(p, baseUrl).toString();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: designDir(app), stdio: "pipe" }).toString();
    const changed = () =>
      git("status", "--porcelain", "--untracked-files=all")
        .split("\n")
        .filter(Boolean)
        .map((l) => l.slice(3))
        .filter((f) => !/^(?:\.inspa|node_modules|\.next)\//.test(f) && f !== "next-env.d.ts")
        .sort();

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      app = makeDemoCopy(`.e2e-mkreal-${fx.name}-`, join(product, "e2e", "fixtures", fx.name));
      seedWorkspace(app, WORKSPACE);
      const started = await startInspa(app);
      inspa = started.child;
      baseUrl = await openDesign(started.url);
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (app) await removeDir(app);
    });

    test("Make it a new screen: Pricing lands at the drawn route and its frame loads /pricing live; a prompt on it targets the page", async ({
      page,
      request,
    }, info) => {
      test.setTimeout(240_000);
      const made = await request.post(url("/api/explore-drafts"), {
        headers: headers(),
        data: { name: "pricing", intent: { asked: "A pricing page" }, files: { "A.tsx": PRICING_TAKE } },
      });
      expect(made.status(), await made.text()).toBe(200);
      const real = await request.post(url("/api/explore-drafts/pricing/make-real"), { headers: headers(), data: { to: "route", route: "/pricing" } });
      expect(real.status(), await real.text()).toBe(200);
      const body = (await real.json()) as { made: { page: { file: string; route: string }; files: string[] } };
      expect(body.made.page).toEqual({ file: fx.pricing, route: "/pricing" });
      expect(changed()).toEqual([fx.pricing, ...fx.also].sort());
      if (fx.name === "tanstack-router-routes") {
        expect(readFileSync(join(designDir(app), fx.pricing), "utf8")).toContain(`export const Route = createFileRoute("/pricing")({ component: Pricing });`);
        expect(readFileSync(join(designDir(app), "src/routeTree.gen.ts"), "utf8")).toContain(
          `import { Route as PricingRouteImport } from "./routes/pricing.js";`,
        );
      }

      // Discovery serves /pricing from the new page.
      const routes = (await (await request.get(url("/api/routes"), { headers: headers() })).json()) as {
        routes: Array<{ path: string; file: string; page?: { file: string } }>;
      };
      const pricing = routes.routes.find((r) => r.path === "/pricing");
      expect(pricing?.page?.file ?? pricing?.file, JSON.stringify(routes.routes)).toBe(fx.pricing);

      // The Pricing frame loads /pricing live: the new page's heading, not a 404.
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.addInitScript(() => {
        try {
          localStorage.setItem("inspa.editor.welcomed", "1");
        } catch {
          // Storage blocked: the toast just shows.
        }
      });
      await page.goto(baseUrl);
      await expect(page.locator('[data-frame="s2"] iframe.ed-app')).toHaveAttribute("data-loaded", "", { timeout: 120_000 });
      const pricingDoc = page.frameLocator('[data-frame="s2"] iframe.ed-app');
      await expect(pricingDoc.getByRole("heading", { level: 1, name: "Pricing" })).toBeVisible({ timeout: 90_000 });
      await expect(pricingDoc.getByText("Plans for every team.")).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${fx.name}-pricing-live.png`) });

      // A prompt on the Pricing screen changes only its page (SR-3).
      const others = [fx.invoices, ...fx.also].map((f) => readFileSync(join(designDir(app), f), "utf8"));
      const pageBefore = readFileSync(join(designDir(app), fx.pricing), "utf8");
      const edit = await request.post(url("/api/edit"), {
        headers: headers(),
        data: { prompt: "Overdue rows louder", screen: { route: "/pricing" } },
        timeout: 90_000,
      });
      expect(edit.status(), await edit.text()).toBe(200);
      expect(((await edit.json()) as { files: string[] }).files).toEqual([fx.pricing]);
      expect(changed()).toEqual([fx.pricing, ...fx.also].sort());
      expect(readFileSync(join(designDir(app), fx.pricing), "utf8")).not.toBe(pageBefore);
      expect([fx.invoices, ...fx.also].map((f) => readFileSync(join(designDir(app), f), "utf8"))).toEqual(others);

      // Undo the prompt, then Make it real: one step each, so the page goes and any route tree is back byte-for-byte.
      const alsoBefore = fx.also.map((f) => execFileSync("git", ["show", `HEAD:${f}`], { cwd: app }).toString());
      for (let i = 0; i < 2; i++) {
        const undo = await request.post(url("/api/session/undo"), { headers: headers(), data: {} });
        expect(undo.status(), await undo.text()).toBe(200);
      }
      await expect.poll(() => changed(), { timeout: 20_000 }).toEqual([]);
      expect(fx.also.map((f) => readFileSync(join(designDir(app), f), "utf8"))).toEqual(alsoBefore);
    });

    test("Replace Invoices from an explore pick changes only the invoices page; Undo restores it byte-for-byte", async ({ request }) => {
      test.setTimeout(180_000);
      const original = readFileSync(join(designDir(app), fx.invoices));
      const made = await request.post(url("/api/explore-drafts"), {
        headers: headers(),
        data: { prompt: "Louder invoices", takes: 3, name: "louder", parent: { route: "/invoices" } },
        timeout: 120_000,
      });
      expect(made.status(), await made.text()).toBe(200);
      const explore = ((await made.json()) as { explore: Array<{ id: string; parent: { route: string; file?: string } }> }).explore;
      expect(explore.map((e) => e.id)).toEqual(["louder-a", "louder-b", "louder-c"]);
      expect(explore[1]!.parent).toEqual({ route: "/invoices", file: fx.invoices });
      const pick = await request.post(url("/api/explore-drafts/louder-b/pick"), { headers: headers(), data: { losers: ["louder-a", "louder-c"] } });
      expect(pick.status(), await pick.text()).toBe(200);
      const before = changed();

      const real = await request.post(url("/api/explore-drafts/louder-b/make-real"), { headers: headers(), data: { to: "route" } });
      expect(real.status(), await real.text()).toBe(200);
      expect(((await real.json()) as { made: { page: { file: string; route: string } } }).made.page).toEqual({ file: fx.invoices, route: "/invoices" });
      expect(changed().filter((f) => !before.includes(f))).toEqual([fx.invoices]);
      const written = readFileSync(join(designDir(app), fx.invoices), "utf8");
      expect(written).not.toBe(original.toString("utf8"));
      if (fx.name === "tanstack-router-routes") expect(written).toContain(`createFileRoute("/invoices")`);

      const undo = await request.post(url("/api/session/undo"), { headers: headers(), data: {} });
      expect(undo.status(), await undo.text()).toBe(200);
      await expect.poll(() => readFileSync(join(designDir(app), fx.invoices)).equals(original), { timeout: 20_000 }).toBe(true);
      expect(changed()).toEqual(before);
    });
  });
}
