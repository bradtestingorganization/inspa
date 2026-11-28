// Playwright project `props` (derived from this file, see e2e/projects.mjs): instance props (#212): Button variant from the props panel → one line changed, no agent → undo; starts `inspa` itself
//
// E2E for instance props (#212): select the "Export" <Button> on the canvas → Inspector → its
// `variant` select → pick "primary" → InvoicesPage.tsx changes at that call site's line only
// (no agent call) → hot reload shows it → History has an Inspector step → Undo restores it.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, readText, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-props-");
  const started = await startInspa(tmp);
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("change one Button's variant from the props panel → that line only, no agent → undo restores it", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const exportLine = '<Button variant="secondary">Export</Button>';
  expect(original).toContain(exportLine);
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)/.test(req.url()) && req.method() === "POST") agentCalls.push(req.url());
  });

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const button = app.getByRole("button", { name: "Export" });
  await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
  await expect(button).toHaveClass(/btn--secondary/);
  await expect(async () => {
    await button.click();
    await expect(page.getByTestId("selection-chip")).toContainText("Button", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  await openPanel(page, "inspector");
  const panel = page.getByTestId("instance-props");
  await expect(panel).toContainText("InvoicesPage.tsx:32");
  const variant = panel.getByLabel("variant");
  await expect(variant).toHaveValue("secondary", { timeout: 10_000 });

  // Simple's selection is an outline and a plain name (#15, master doc "What each depth shows"): no props panel.
  const depth = page.getByTestId("depth-switch");
  await depth.getByRole("button", { name: "Simple" }).click();
  await expect(depth).toHaveAttribute("data-depth", "simple");
  await expect(panel).toHaveCount(0);
  await depth.getByRole("button", { name: "Pro" }).click();
  await expect(depth).toHaveAttribute("data-depth", "pro");
  await expect(variant).toHaveValue("secondary", { timeout: 10_000 });
  await variant.selectOption("primary");

  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await expect(page.getByRole("status")).toContainText('<Button> variant: "secondary" → "primary"');
  const edited = readFileSync(file, "utf8");
  expect(edited).toBe(original.replace(exportLine, '<Button variant="primary">Export</Button>'));
  // Exactly one line differs: the Export call site; "Try again" (also secondary) is untouched.
  const a = original.split("\n");
  const b = edited.split("\n");
  expect(b.length).toBe(a.length);
  const diff = a.map((l, i) => (l === b[i] ? -1 : i + 1)).filter((n) => n > 0);
  expect(diff).toEqual([a.findIndex((l) => l.includes(exportLine)) + 1]);
  expect(edited).toContain('<Button variant="secondary">Try again</Button>');
  expect(agentCalls).toEqual([]);

  // Hot reload renders the real change.
  await expectInApp(page, () => expect(app.getByRole("button", { name: "Export" })).toHaveClass(/btn--primary/, { timeout: 20_000 }));

  await openPanel(page, "history");
  const step = page.getByTestId("history-step-1");
  await expect(step).toContainText('<Button> variant: "secondary" → "primary"');
  await expect(step).toContainText("src/billing/InvoicesPage.tsx");

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
  await expectInApp(page, () => expect(app.getByRole("button", { name: "Export" })).toHaveClass(/btn--secondary/, { timeout: 20_000 }));
});
