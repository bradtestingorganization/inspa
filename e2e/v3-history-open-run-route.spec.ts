// V3-10 History after an open run (#1582): a prompt sent with nothing selected records the screen its plan changes, and
// its before/after pictures are taken there. Opening that change shows Customers in Before/After, puts the split on the
// Customers frame, and viewing that turn marks the Customers frame and dims the others.
import type { ChildProcess } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeEach(async () => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-v3-history-open-route-");
  const started = await startInspa(app, {});
  inspa = started.child;
  baseUrl = started.url;
});

test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

/** What the composer sends with nothing selected (hostComposer `openTargetFor`): the canvas's screens, no route. */
async function openRun(page: Page, prompt: string) {
  const steps = page.getByTestId("editor-steps");
  const before = (await steps.getAttribute("aria-label")) ?? "";
  await page.evaluate(
    (pr) =>
      window.dispatchEvent(
        new CustomEvent("inspa:prompt", { detail: { prompt: pr, target: { kind: "open", visible: ["/invoices", "/customers", "/dashboard"] } } }),
      ),
    prompt,
  );
  await expect(steps).not.toHaveAttribute("aria-label", before, { timeout: 60_000 });
}

test("#1582: an open run that changes Customers is shown on Customers in History", async ({ page }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });

  // A first run warms the daemon's screenshot browser (a cold one skips the before picture: "wasn't set up yet").
  await openRun(page, "tighten the invoices table");
  await expect
    .poll(
      async () => {
        const r = (await (await page.request.get(new URL("/api/session/shots", baseUrl).toString())).json()) as { steps: Array<{ after?: { page?: string } }> };
        return r.steps.some((s) => !!s.after?.page);
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  await openRun(page, "tighten the customers table");
  await openRun(page, "tighten the invoices table");

  // The daemon recorded each step on its planned screen, and pictured both sides there.
  const session = (await (await page.request.get(new URL("/api/session", baseUrl).toString())).json()) as {
    session: { steps: Array<{ n: number; route?: string; files?: string[] }> };
  };
  const [customers, invoices] = session.session.steps.slice(-2);
  expect(customers, JSON.stringify(session.session.steps)).toMatchObject({ route: "/customers" });
  expect(invoices, JSON.stringify(session.session.steps)).toMatchObject({ route: "/invoices" });
  const shots = (await (await page.request.get(new URL("/api/session/shots", baseUrl).toString())).json()) as {
    steps: Array<{ n: number; before?: { page?: string; skipped?: string }; after?: { page?: string; skipped?: string } }>;
  };
  const pictured = shots.steps.find((s) => s.n === customers!.n);
  expect(pictured?.before?.page, JSON.stringify(pictured)).toBeTruthy();
  expect(pictured?.after?.page, JSON.stringify(pictured)).toBeTruthy();

  const frame = (route: string) => page.locator(`[data-testid="editor-frame"][aria-label$=", ${route}"]`);
  await expect(frame("/customers")).toHaveCount(1);

  // Viewing the Customers turn (one turn ago): the Customers frame shows it, the other screens dim.
  await page.keyboard.press("Shift+H");
  const list = page.getByTestId("history-entries");
  await expect(list.getByTestId("history-entry")).toHaveCount(3, { timeout: 10_000 });
  await list.getByTestId("history-entry").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("history-viewing")).toContainText("Viewing 1 turn ago", { timeout: 5000 });
  await expect(frame("/customers")).toHaveAttribute("data-viewing", "1");
  for (const route of ["/invoices", "/dashboard"]) {
    const other = frame(route);
    if (await other.count()) await expect(other).toHaveAttribute("data-viewing-dim", "");
  }
  await page.screenshot({ path: info.outputPath("viewing-customers-turn.png") });

  // ↵ opens the change: Before/After are pictures of Customers and the split sits on the Customers frame.
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("history-file").first()).toHaveText("src/customers/CustomersPage.tsx", { timeout: 5000 });
  const ba = page.getByTestId("history-before-after");
  await expect(ba.locator("img")).toHaveCount(2, { timeout: 15_000 });
  await expect(frame("/customers").getByTestId("compare-slider")).toBeVisible({ timeout: 5000 });
  await page.screenshot({ path: info.outputPath("change-opened-customers.png") });
});
