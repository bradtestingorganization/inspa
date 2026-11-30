// Record a flow in Interact mode (master doc › E05 Flow, FR-14: "Make one: select frames in order and New flow, or
// record one in Interact mode"; #742), on the Ledgerly demo with INSPA_AGENT=fake:
//   1. With Dashboard selected, I enters Interact and a bar under the banner offers Record a flow.
//   2. Recording, plain clicks on the app's own nav links inside the Dashboard frame (Invoices, then Customers) add
//      the screens arrived at: "Recording · 3 screens".
//   3. Stop asks for a name; Enter saves the flow to inspa/canvas.json (Dashboard, Invoices, Customers) and picks it:
//      its steps get ink numbers on the canvas.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1360, y: 0, w: 1280, h: 800 },
    { id: "s3", route: "/customers", label: "Customers", viewport: "desktop", x: 2720, y: 0, w: 1280, h: 800 },
  ],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-flow-record-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** The page point of the app's link `name` inside frame `id` (the frame is scaled by the camera). */
async function linkAt(page: Page, id: string, name: string) {
  const iframe = page.locator(`[data-frame="${id}"] iframe`);
  const f = await iframe.evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator(`[data-frame="${id}"] iframe`)
    .getByRole("link", { name, exact: true })
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
}

test("record a flow in Interact: walk Dashboard → Invoices → Customers, Stop, name it; saved and picked", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  // Not in Interact: no record bar.
  await expect(page.getByTestId("flow-record")).toHaveCount(0);
  // Select Dashboard and focus it (F), so its frame is live and big enough to click in.
  await page
    .locator('[data-frame="s1"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 30, y: 8 } });
  await page.keyboard.press("f");
  await expect(page.locator('[data-frame="s1"] iframe')).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const dash = page.frameLocator('[data-frame="s1"] iframe');
  await expect(dash.locator("h1")).toHaveText("Dashboard", { timeout: 30_000 });
  await page.keyboard.press("i");
  await expect(page.getByTestId("editor-interact-banner")).toBeVisible();
  const bar = page.getByTestId("flow-record");
  await expect(bar).toBeVisible();
  await expect(bar).toHaveAttribute("data-phase", "idle");
  await page.getByTestId("flow-record-start").click();
  await expect(page.getByTestId("flow-record-count")).toHaveText("Recording · 1 screen");

  // Plain clicks reach the app: its nav links navigate inside the Dashboard frame, and each screen is a step.
  let p = await linkAt(page, "s1", "Invoices");
  await page.mouse.click(p.x, p.y);
  await expect(dash.locator("h1")).toHaveText("Invoices");
  await expect(page.getByTestId("flow-record-count")).toHaveText("Recording · 2 screens");
  p = await linkAt(page, "s1", "Customers");
  await page.mouse.click(p.x, p.y);
  await expect(dash.locator("h1")).toHaveText("Customers");
  await expect(page.getByTestId("flow-record-count")).toHaveText("Recording · 3 screens");

  await page.getByTestId("flow-record-stop").click();
  const name = page.getByTestId("flow-record-name");
  await expect(name).toBeFocused();
  await name.fill("Get paid");
  await name.press("Enter");
  await expect(bar).toHaveAttribute("data-phase", "idle");

  // Saved in inspa/canvas.json in the order walked, and picked: the steps get ink numbers on the canvas.
  await expect
    .poll(async () => {
      const r = await fetch(new URL("/api/workspace", baseUrl));
      const { workspace } = (await r.json()) as { workspace: { flows?: { name: string; screens: string[] }[] } };
      return workspace.flows?.map((f) => [f.name, f.screens]);
    })
    .toEqual([["Get paid", ["s1", "s2", "s3"]]]);
  await expect(page.locator('[data-frame="s1"]').getByTestId("editor-step")).toHaveText("1");
  await expect(page.locator('[data-frame="s2"]').getByTestId("editor-step")).toHaveText("2");
  await expect(page.locator('[data-frame="s3"]').getByTestId("editor-step")).toHaveText("3");

  // V leaves Interact (the editor has the keyboard again after a click on the empty canvas) and the bar goes.
  await page.getByTestId("editor-interact-exit").click();
  await expect(bar).toHaveCount(0);
});
