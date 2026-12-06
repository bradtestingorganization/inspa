// Playwright project `editor-explore-frame` (derived from this file, see e2e/projects.mjs): an explore draft's frame on
// the new editor's canvas renders the draft itself (#315; master doc › MODE-Drafts, FR-19), over the real daemon's
// explore-draft routes on a demo copy:
//   1. An explore draft made through `POST /api/explore-drafts`.
//   2. Its frame's iframe loads the app's component page (the harness on the app's origin), not a path on inspa's own
//      origin: before the fix the root-relative page fell through to inspa's SPA and the frame drew a nested editor.
//   3. The frame shows the draft's own markup and no editor inside it.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  flows: [],
};
const MARK = "Explore frame render check";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-explore-frame-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  const res = await request.post(new URL("/api/explore-drafts", baseUrl).toString(), {
    headers: { origin: new URL(baseUrl).origin },
    data: {
      name: "plans",
      intent: { asked: "Plans page" },
      files: { "A.tsx": `export default function PlansDraft() { return <main data-draft="plans">${MARK}</main>; }\n` },
    },
  });
  expect(res.status(), await res.text()).toBe(200);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("an explore draft's frame renders the draft from the app's harness, not a nested editor", async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  const frame = page.locator('[data-frame="explore:plans"]');
  await expect(frame).toHaveCount(1, { timeout: 30_000 });

  const iframe = frame.locator("iframe.ed-app");
  await expect(iframe).toHaveCount(1, { timeout: 15_000 });
  const src = (await iframe.getAttribute("src")) ?? "";
  const url = new URL(src, baseUrl);
  expect(url.origin, `explore frame src ${src}`).not.toBe(new URL(baseUrl).origin);
  expect(url.pathname).toBe("/__inspa/component");
  expect(url.searchParams.get("name")).toBe("PlansDraft");

  const inside = frame.frameLocator("iframe.ed-app");
  await expect(inside.locator('[data-draft="plans"]')).toHaveText(MARK, { timeout: 30_000 });
  await expect(inside.getByTestId("editor-rail")).toHaveCount(0);
  await frame.scrollIntoViewIfNeeded();
  await frame.screenshot({ path: info.outputPath("explore-frame.png") });
});
