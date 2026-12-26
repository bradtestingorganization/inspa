// Playwright project `fixture-page-errors` (derived from this file, see e2e/projects.mjs): the sample app loads with no
// page errors (AU-16c, #1674; master doc › PM-Audit, E08–E10 row; audit #1647). On a copy of examples/ledgerly,
// INSPA_AGENT=fake, with one screen per route GET /api/routes finds (e2e/page-errors.ts):
//   1. every frame loads, then every state in each screen's state menu (Data, Empty, Error, Loading, Request error, and
//      any pinned state) is shown in turn;
//   2. the Library opens and every card's preview loads;
//   3. every component in the catalog renders alone through the app's harness with no props
//      (`/__inspa/component?...&single=1`, the Library's single render and a component frame's): InvoiceTable's
//      single render is where #1667's error was;
// and no frame logged a page error or a console error on the way. A failure names the step (frame and state, or the
// Library card) and the error's first line. The PR tier runs it when packages/core, packages/ui, packages/vite-plugin,
// examples/ or e2e/ change (e2e/affected.json `manual`); the router fixtures get the same sweep in
// e2e/fixture-page-errors-routers.spec.ts.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";
import { openCanvas, PageErrors, sweepWorkspace, visitComponents, visitLibrary, visitStates } from "./page-errors";

// Ledgerly's routes (examples/ledgerly/src/App.tsx). The spec checks GET /api/routes still lists them, so a new route
// is not left out of the sweep without a red test.
const ROUTES = ["/dashboard", "/invoices", "/customers", "/settings"];

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-fixture-page-errors-");
  seedWorkspace(app, sweepWorkspace(ROUTES));
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Ledgerly: every screen, every state and every Library preview loads with no page error", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = new PageErrors(page, baseUrl);
  const res = await page.request.get(new URL("/api/routes", baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin } });
  const found = ((await res.json()) as { routes: Array<{ path: string }> }).routes.map((r) => r.path);
  expect(found.filter((p) => !/[:$[*]/.test(p) && p !== "/").sort(), "the sweep covers every Ledgerly route").toEqual([...ROUTES].sort());

  const ids = await openCanvas(page, baseUrl, ROUTES.length);
  const states = await visitStates(page, errors, ids, ROUTES);
  // Ledgerly declares Empty and Error for every page. Only Invoices loads data, so only it can be loading (a failed request shows as its Error).
  expect(states).toBeGreaterThanOrEqual(ROUTES.length * 3 + 1);
  const previews = await visitLibrary(page, errors);
  expect(previews, "the Library shows Ledgerly's component previews").toBeGreaterThan(0);
  const appUrl = (await page.locator('[data-frame="s1"] iframe.ed-app').getAttribute("src")) ?? "";
  const components = await visitComponents(page, errors, baseUrl, appUrl);
  expect(components, "Ledgerly's components each rendered alone").toBeGreaterThan(0);
  await errors.flush();
  expect(errors.hits, `page errors on Ledgerly:\n${errors.report()}`).toEqual([]);
});
