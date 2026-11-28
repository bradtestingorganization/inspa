// Playwright project `add-variant` (derived from this file, see e2e/projects.mjs): Add variant (#455): Library → Button → Add variant ghost from secondary → union + .btn--ghost via the fake agent, rendered next to the others; starts `inspa` itself
//
// E2E for Add variant (#455), with the fake agent: Library → Button → Add variant… → ghost from
// secondary → one agent edit adds "ghost" to the variant union and a .btn--ghost rule → the Library
// shows ghost rendered live next to primary and secondary, and the step is in History.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-add-variant-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Library → Button → Add variant ghost → it renders next to the others", async ({ page }) => {
  test.setTimeout(120_000);
  const canvas = page.frameLocator('iframe[title="Your app"]');
  const library = page.getByRole("region", { name: "Library" });
  const detail = page.getByRole("region", { name: "Library component" });

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(canvas.getByRole("button", { name: "New invoice" }).first()).toBeVisible({ timeout: 30_000 }));
  await openPanel(page, "library");
  await library.getByRole("button", { name: /^Button,/ }).click();
  await expect(detail.getByRole("heading", { name: "<Button>" })).toBeVisible();

  await detail.getByRole("button", { name: "Add variant…" }).click();
  const form = detail.getByRole("form", { name: "Add variant variant" });
  await form.getByLabel("Name").fill("ghost");
  await form.getByLabel("Start from").selectOption("secondary");
  await form.getByLabel("Look").fill("Transparent background, accent text");
  await form.getByRole("button", { name: "Add variant" }).click();

  await expect(detail.getByTestId("library-variant-added")).toContainText('Added variant="ghost" to <Button>', { timeout: 60_000 });
  const tsx = readFileSync(join(app, "src/components/Button.tsx"), "utf8");
  expect(tsx).toContain('"primary" | "secondary" | "ghost"');
  expect(readFileSync(join(app, "src/components/Button.css"), "utf8")).toContain(".btn--ghost {");

  // The new value is a choice, selected, and the strip renders every value side by side.
  await expect(detail.getByRole("group", { name: "variant" }).getByRole("button", { name: "ghost" })).toHaveAttribute("aria-pressed", "true");
  const strip = detail.getByTestId("library-variant-strip");
  await expect(strip.getByRole("listitem")).toHaveText([/primary/, /secondary/, /ghost\s*new/]);
  const ghost = page.frameLocator('iframe[title="Button variant=ghost"]').getByRole("button");
  await expect(ghost).toHaveClass(/btn--ghost/, { timeout: 30_000 });
  // Copied from secondary by the fake agent: --color-surface (#ffffff), not the primary accent.
  await expect.poll(() => ghost.evaluate((el) => getComputedStyle(el).backgroundColor), { timeout: 30_000 }).toBe("rgb(255, 255, 255)");
  await expect(page.frameLocator('[data-testid="library-preview"]').getByRole("button")).toHaveClass(/btn--ghost/, { timeout: 30_000 });
});
