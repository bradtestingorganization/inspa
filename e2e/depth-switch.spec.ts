// Playwright project `depth-switch` (derived from this file, see e2e/projects.mjs): Simple and Pro (#31): the switch in the top bar, pressed state, remembered across a reload; starts `inspa` itself
//
// E2E for the depth switch, with the fake agent: the editor opens in Pro (no project default yet), Simple is one
// click, and the choice survives a reload. Panels hiding themselves in Simple is the editor lane's wiring of the
// flags (packages/ui/src/modes), checked there.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-depth-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  removeDir(tmp);
});

test("the depth switch: Pro by default, Simple on a click, remembered after a reload", async ({ page }, info) => {
  await page.goto(inspaUrl);
  const sw = page.getByTestId("depth-switch");
  await expect(sw).toBeVisible();
  const simple = sw.getByRole("button", { name: "Simple" });
  const pro = sw.getByRole("button", { name: "Pro" });
  await expect(pro).toHaveAttribute("aria-pressed", "true");
  await info.attach("topbar-pro", { body: await page.locator(".ip-topbar").screenshot(), contentType: "image/png" });

  await simple.click();
  await expect(simple).toHaveAttribute("aria-pressed", "true");
  await expect(sw).toHaveAttribute("data-depth", "simple");
  await info.attach("topbar-simple", { body: await page.locator(".ip-topbar").screenshot(), contentType: "image/png" });

  await page.reload();
  await expect(page.getByTestId("depth-switch")).toHaveAttribute("data-depth", "simple");
  await expect(page.getByTestId("depth-switch").getByRole("button", { name: "Simple" })).toHaveAttribute("aria-pressed", "true");
});
