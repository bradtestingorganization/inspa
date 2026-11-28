// Playwright project `direct-write` (derived from this file, see e2e/projects.mjs): Direct write (#1373): type "smaller" on the page title → preview chip → Enter writes the token into its own CSS rule, no agent → History says Direct write → ⌘/Ctrl+Enter still asks the agent → a shared class or inline styles say Agent only before typing (#1493); starts `inspa` itself
//
// E2E for Direct write (#1373) in a CSS token project (the Invoices demo): select the page title
// (`.page-header__title`, used by that one element) → type "smaller" → the composer shows
// "Direct write · font-size: font-size-xl → font-size-lg" → Enter rewrites that one declaration in
// PageHeader.css with no /api/edit call → the step says "Direct write" → Undo restores the file.
// Then Ctrl/⌘+Enter on a recognised request goes to the (fake) agent. An element whose class three
// elements share, or one with inline styles, has no direct-write path: the composer says "Agent only"
// before anything is typed (#1493), with the reason on hover or focus, and the request goes to the agent.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, panelTab, readText, removeDir, selectInApp, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-direct-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("a plain request is previewed, written into the element's rule with no agent, and can still be sent to the agent", async ({ page }) => {
  test.setTimeout(240_000);
  const file = join(tmp, "src", "layout", "PageHeader.css");
  const original = readFileSync(file, "utf8");
  const agentCalls: string[] = [];
  const directCalls: string[] = [];
  page.on("request", (req) => {
    if (req.method() !== "POST") return;
    if (/\/api\/(edit|variants)$/.test(req.url())) agentCalls.push(req.url());
    if (/\/api\/style-edit$/.test(req.url())) directCalls.push(req.url());
  });
  const app = page.frameLocator('iframe[title="Your app"]');
  const status = page.locator('.ip-status[role="status"][data-state]');
  const title = app.getByRole("heading", { level: 1 });
  const composer = page.getByLabel("Describe the change");
  const chip = page.getByTestId("direct-chip");
  const fontSize = () => title.evaluate((el) => getComputedStyle(el).fontSize);

  await test.step("select the page title and type a plain request: the chip previews the token step", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, title, "PageHeader.tsx:14");
    expect(await fontSize()).toBe("24px");
    await expect(page.getByTestId("agent-only")).toHaveCount(0); // it has a direct-write path: nothing is said (#1493)
    await composer.fill("make it pop");
    await expect(chip).toHaveCount(0);
    await composer.fill("a bit smaller");
    await expect(chip).toContainText("font-size: font-size-xl → font-size-lg", { timeout: 30_000 });
    await expect(chip).toContainText("Direct write");
    await expect(chip).toBeVisible();
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  await test.step("Enter writes that one declaration, with no agent call; the app hot-reloads", async () => {
    await composer.press("Enter");
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(status).toContainText("Direct write");
    expect(readFileSync(file, "utf8")).toBe(original.replace("font-size: var(--font-size-xl);", "font-size: var(--font-size-lg);"));
    expect(directCalls).toHaveLength(1);
    expect(agentCalls).toEqual([]);
    await expect(composer).toHaveValue("");
    await expectInApp(page, () => expect.poll(fontSize, { timeout: 20_000 }).toBe("18px"), 75_000);
  });

  await test.step("the change row says Direct write, with the typed request as its headline", async () => {
    const historyTab = panelTab(page, "history");
    await expect(async () => {
      await historyTab.click();
      await expect(historyTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByTestId("history-step-1")).toContainText("a bit smaller", { timeout: 30_000 });
    await expect(page.getByTestId("history-direct-1")).toHaveText("Direct write");
    await expect(page.getByTestId("history-direct-1")).toBeVisible();
  });

  await test.step("Undo restores the file", async () => {
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expectInApp(page, () => expect.poll(fontSize, { timeout: 20_000 }).toBe("24px"), 75_000);
  });

  await test.step("Ctrl/⌘+Enter sends a recognised request to the agent instead", async () => {
    await selectInApp(page, title, "PageHeader.tsx:14");
    await composer.fill("less bold");
    await expect(chip).toContainText("font-weight: font-weight-semibold → font-weight-medium", { timeout: 30_000 });
    await composer.press("ControlOrMeta+Enter");
    await expect.poll(() => agentCalls.length, { timeout: 30_000 }).toBe(1);
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(directCalls).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toContain("font-weight: var(--font-weight-semibold);");
  });

  // Agent only (#1493): the composer says so before anything is typed, for an element with no direct-write path.
  const agentOnly = page.getByTestId("agent-only");
  const tip = page.locator(".ip-kit-tooltip");

  await test.step("the agent's edit gave the title inline styles: it is agent only from now on", async () => {
    await expect(composer).toHaveValue("");
    await expect(agentOnly).toHaveText("Agent only", { timeout: 30_000 });
    // By keyboard: Tab on from the composer reaches the label, and focus shows the reason.
    await composer.focus();
    const focused = () => agentOnly.evaluate((el) => el === document.activeElement);
    for (let i = 0; i < 12 && !(await focused()); i++) await page.keyboard.press("Tab");
    await expect(agentOnly).toBeFocused();
    await expect(tip).toContainText("has inline styles", { timeout: 10_000 });
    await composer.focus();
    await expect(tip).toHaveCount(0);
  });

  await test.step("a class three elements share: Agent only before typing, the reason on hover, and the request goes straight to the agent", async () => {
    const label = app.locator(".invoice-summary__label").first();
    await expectInApp(page, () => expect(label).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, label, "InvoicesPage.tsx:59");
    await expect(composer).toHaveValue("");
    await expect(agentOnly).toHaveText("Agent only", { timeout: 30_000 });
    await expect(agentOnly).toBeVisible();
    await agentOnly.hover();
    await expect(tip).toContainText(".invoice-summary__label styles other elements too", { timeout: 10_000 });
    await composer.fill("use color-ink");
    await expect(composer).toHaveValue("use color-ink");
    await expect(agentOnly).toBeVisible();
    await expect(chip).toHaveCount(0);
    await composer.press("Enter");
    await expect.poll(() => agentCalls.length, { timeout: 30_000 }).toBe(2);
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(directCalls).toHaveLength(1);
  });

  await test.step("the label follows the selection: gone on the subtitle, which has a rule of its own", async () => {
    const subtitle = app.locator(".page-header__subtitle");
    await selectInApp(page, subtitle, "PageHeader.tsx:15");
    await expect(agentOnly).toHaveCount(0, { timeout: 30_000 });
    await composer.fill("smaller");
    await expect(chip).toContainText("Direct write", { timeout: 30_000 });
  });
});
