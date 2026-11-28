// Playwright project `prod` (derived from this file, see e2e/projects.mjs): `vite preview` of the production build (must be unstamped)

import { expect, test } from "@playwright/test";

test("production build: demo renders with no data-inspa-* attributes", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("table")).toBeVisible();

  const stamped = await page.evaluate(
    () =>
      Array.from(document.querySelectorAll("*")).filter((el) =>
        Array.from(el.attributes).some((a) => a.name.startsWith("data-inspa-")),
      ).length,
  );
  expect(stamped).toBe(0);
  expect(await page.evaluate(() => "__INSPA__" in window)).toBe(false);
});

test("production build: no component harness (#211)", async ({ request }) => {
  const res = await request.get("/__inspa/component?name=Button");
  // `vite preview` falls back to the app's index.html (or 404s): never the harness page.
  const html = await res.text();
  expect(html).not.toContain("@inspa/harness");
  expect(html).not.toContain("Inspa component view");
});
