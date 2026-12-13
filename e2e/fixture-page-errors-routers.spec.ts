// Playwright project `fixture-page-errors-routers` (derived from this file, see e2e/projects.mjs): the router fixtures
// load with no page errors (AU-16c, #1674), the same sweep as e2e/fixture-page-errors.spec.ts runs on Ledgerly
// (e2e/page-errors.ts): one screen per route GET /api/routes finds, every state in each screen's state menu, every
// Library preview and every component rendered alone through the app's harness (Vite apps; Next has none), with no
// page error or console error from any frame. The fixtures are the ones screen-routers.spec.ts and
// open-run-routers.spec.ts use (React Router, no router, Next App and Pages Router, TanStack Router file routes).
// The PR tier runs it only when one of those fixtures (or the sweep) changes (e2e/affected.json `manual`): Next and
// TanStack start real dev servers, too slow for every PR. main-e2e.yml runs it with every spec, every 2 hours.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";
import { type KnownError, openCanvas, PageErrors, staticRoutes, sweepWorkspace, visitComponents, visitLibrary, visitStates } from "./page-errors";

const FIXTURES = ["react-router-app", "no-router-app", "next-app-routes", "next-pages-routes", "tanstack-router-routes"];

/**
 * Known errors per fixture, each with its open bug ticket (#1674: allowed only while the ticket is open; remove the
 * entry when it closes). A Vite app opened with no inspa plugin still gets Library previews at /__inspa/component,
 * which nothing serves: each preview 404s (#1887). On the Next Pages Router fixture, Request error throws in the
 * overlay (#1898).
 */
const HARNESS_404: KnownError = { ticket: 1887, match: /\/__inspa\/component\?/ };
const KNOWN: Record<string, KnownError[]> = {
  "react-router-app": [HARNESS_404],
  "no-router-app": [HARNESS_404],
  "tanstack-router-routes": [HARNESS_404],
  "next-pages-routes": [{ ticket: 1898, match: /matchers\.some is not a function/ }],
};

for (const name of FIXTURES) {
  test.describe(name, () => {
    test.describe.configure({ mode: "serial" });
    let app = "";
    let inspa: ChildProcess | undefined;
    let baseUrl = "";

    test.beforeAll(async () => {
      test.setTimeout(180_000);
      app = makeDemoCopy(`.e2e-page-errors-${name}-`, join(product, "e2e", "fixtures", name));
      const started = await startInspa(app);
      inspa = started.child;
      baseUrl = started.url;
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (app) await removeDir(app);
      expect(app && existsSync(app), `fixture copy ${app} should be removed`).toBeFalsy();
    });

    test(`${name}: every screen, every state and every component loads with no page error`, async ({ page }) => {
      test.setTimeout(300_000);
      // Every route the app has, as the screens of a fresh workspace (the daemon reads it when the editor opens).
      const routes = await staticRoutes(page, baseUrl);
      expect(routes.length, `${name} has routes`).toBeGreaterThan(0);
      seedWorkspace(app, sweepWorkspace(routes));
      const errors = new PageErrors(page, baseUrl, KNOWN[name]);
      const ids = await openCanvas(page, baseUrl, routes.length);
      await visitStates(page, errors, ids, routes);
      await visitLibrary(page, errors);
      const appUrl = (await page.locator('[data-frame="s1"] iframe.ed-app').getAttribute("src")) ?? "";
      await visitComponents(page, errors, baseUrl, appUrl);
      await errors.flush();
      expect(errors.hits, `page errors on ${name}:\n${errors.report()}`).toEqual([]);
    });
  });
}
