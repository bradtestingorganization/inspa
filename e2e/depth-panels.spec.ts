// Playwright project `depth-panels` (derived from this file, see e2e/projects.mjs): Simple and Pro, the editor side (#53): the panels read the depth flags; Simple hides the Layers tab and the agent's terminal, Pro shows them; starts `inspa` itself
//
// E2E with the fake agent on a throwaway copy of examples/invoices (a repo with a component library, so it opens in
// Pro): Simple is one click on the top bar's switch and the Layers tab and the activity pane (⌘`) go; Pro brings them
// back; the composer's ×3 is on by default in Simple and off in Pro. File paths and token names are the ticket's next
// part.
import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-depth-panels-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  removeDir(tmp);
});

test("Simple hides the Layers tab and the terminal and asks for ×3; Pro shows them again and asks for one edit", async ({ page }, info) => {
  await page.goto(inspaUrl);
  const sw = page.getByTestId("depth-switch");
  const sidebar = page.getByRole("tablist").filter({ has: page.getByRole("tab", { name: "System" }) });
  const layersTab = sidebar.getByRole("tab", { name: "Layers" });
  const x3 = page.getByTestId("options-x3");
  // A repo with a component library opens in Pro: everything is there.
  await expect(sw).toHaveAttribute("data-depth", "pro");
  await expect(layersTab).toBeVisible();
  await expect(x3).toHaveAttribute("aria-pressed", "false");
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("ControlOrMeta+Backquote");
  await expect(page.getByTestId("activity")).toBeVisible();
  await info.attach("editor-pro", { body: await page.screenshot(), contentType: "image/png" });

  await sw.getByRole("button", { name: "Simple" }).click();
  await expect(sw).toHaveAttribute("data-depth", "simple");
  await expect(layersTab).toHaveCount(0);
  await expect(sidebar.getByRole("tab", { name: "System" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("activity")).toHaveCount(0);
  await expect(x3).toHaveAttribute("aria-pressed", "true");
  await expect(x3).toHaveAttribute("data-value", "3");
  await info.attach("editor-simple", { body: await page.screenshot(), contentType: "image/png" });

  await sw.getByRole("button", { name: "Pro" }).click();
  await expect(layersTab).toBeVisible();
  await expect(page.getByTestId("activity")).toBeVisible();
  await expect(x3).toHaveAttribute("aria-pressed", "false");
});
